import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';

// Every route must either require a permission or be listed here with the
// reason it doesn't. A new route that does neither fails this test, so
// authorization can't be forgotten by omission.
const PUBLIC: Record<string, string> = {
  'GET ': 'landing endpoint, no data',
  'GET health': 'liveness probe',
  'POST github/webhook': 'authenticated by HMAC signature',
  'GET github/setup': 'authenticated by state token; see GithubService.linkInstallation',
  'POST slack/events': 'authenticated by HMAC signature',
  'GET slack/oauth/callback': 'authenticated by state token',
  'POST payments/razorpay/callback': 'authenticated by HMAC signature',
};

const SIGNED_IN: Record<string, string> = {
  'GET plans': 'public price list',
  'GET permissions': 'the static permission catalog',
  'GET files': 'stub, returns 501',
  'POST files': 'stub, returns 501',
  'GET files/:fileId': 'stub, returns 501',
  'DELETE files/:fileId': 'stub, returns 501',
  'GET invitations': "the caller's own",
  'POST invitations/:id/accept': 'bound to the invitee in InvitationService',
  'POST invitations/:id/decline': 'bound to the invitee in InvitationService',
  'GET notifications': "the caller's own",
  'GET notifications/unread-count': "the caller's own",
  'PATCH notifications/:id/read': "the caller's own",
  'GET orgs': "filtered to the caller's orgs",
  'POST orgs': 'no org exists yet to check against',
  'GET orgs/:orgId/permissions': "the caller's own permissions",
  'GET projects': 'filtered to projects the caller can open',
  'GET projects/:projectId/permissions': "the caller's own permissions",
  'POST projects/:projectId/leave': "the caller's own membership",
  'GET users': 'filtered by UserService.findAll',
  'GET users/:userId': 'filtered by UserService.findVisible',
  'GET users/me': 'the caller',
  'PATCH users/me': 'the caller',
};

const ROOT = join(__dirname, '../..');
const HTTP_METHODS = new Set(['Get', 'Post', 'Put', 'Patch', 'Delete']);

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return controllerFiles(path);
    return entry.endsWith('.controller.ts') ? [path] : [];
  });
}

interface Decorator {
  name: string;
  firstArg?: string;
  args: string[];
}

function decoratorsOf(node: ts.HasDecorators): Decorator[] {
  return (ts.getDecorators(node) ?? []).flatMap((decorator) => {
    if (!ts.isCallExpression(decorator.expression)) return [];
    const args = decorator.expression.arguments.map((arg) => (ts.isStringLiteralLike(arg) ? arg.text : arg.getText()));
    return [{ name: decorator.expression.expression.getText(), firstArg: args[0], args }];
  });
}

interface Route {
  id: string;
  requiresPermission: boolean;
  usesPermissionsGuard: boolean;
  authenticated: boolean;
}

function routesIn(file: string): Route[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const routes: Route[] = [];
  source.forEachChild((node) => {
    if (!ts.isClassDeclaration(node)) return;
    const classDecorators = decoratorsOf(node);
    const controller = classDecorators.find((d) => d.name === 'Controller');
    if (!controller) return;
    for (const member of node.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      const decorators = decoratorsOf(member);
      const http = decorators.find((d) => HTTP_METHODS.has(d.name));
      if (!http) continue;
      const all = [...classDecorators, ...decorators];
      const guards = all.filter((d) => d.name === 'UseGuards').flatMap((d) => d.args);
      routes.push({
        id: `${http.name.toUpperCase()} ${[controller.firstArg, http.firstArg].filter(Boolean).join('/')}`,
        requiresPermission: all.some((d) => d.name === 'RequirePermission'),
        usesPermissionsGuard: guards.includes('PermissionsGuard'),
        authenticated: guards.includes('JwtAuthGuard'),
      });
    }
  });
  return routes;
}

describe('route authorization', () => {
  const routes = controllerFiles(ROOT).flatMap(routesIn);

  it('finds the controllers', () => {
    expect(routes.length).toBeGreaterThan(100);
  });

  it('requires a permission on every route, or a stated reason not to', () => {
    const unaccounted = routes.filter((route) => !route.requiresPermission && !(route.id in PUBLIC) && !(route.id in SIGNED_IN));
    expect(unaccounted.map((route) => route.id)).toEqual([]);
  });

  it('requires sign-in everywhere except the listed public routes', () => {
    const open = routes.filter((route) => !route.authenticated).map((route) => route.id);
    expect(open.sort()).toEqual(Object.keys(PUBLIC).sort());
  });

  it('applies PermissionsGuard wherever a permission is declared, or the declaration does nothing', () => {
    expect(routes.filter((route) => route.requiresPermission && !route.usesPermissionsGuard).map((route) => route.id)).toEqual([]);
  });

  it('keeps the exemption lists free of stale entries', () => {
    const ids = new Set(routes.map((route) => route.id));
    expect([...Object.keys(PUBLIC), ...Object.keys(SIGNED_IN)].filter((id) => !ids.has(id))).toEqual([]);
  });
});
