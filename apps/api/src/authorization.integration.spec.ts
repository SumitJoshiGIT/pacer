import { randomUUID } from 'node:crypto';
import { Client, Pool } from 'pg';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { BillingService } from './billing/billing.service';
import { OrgService } from './org/org.service';
import { ProjectService } from './project/project.service';
import { ReportService } from './report/report.service';
import { RoleService } from './role/role.service';
import { UserService } from './user/user.service';

// The attacks from the security audit, against real Postgres. Mocked specs
// can't show these fail, since the bug in each was a query with no scope.
const url = process.env.TEST_POSTGRES_URL;
const describeWithDb = url ? describe : describe.skip;
const MIGRATIONS = join(__dirname, '../../../infra/postgres/migrations');

describeWithDb('tenant isolation against real Postgres', () => {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const adminUrl = () => Object.assign(new URL(url!), { pathname: '/postgres' }).toString();
  let pool: Pool;
  let roles: RoleService;
  let orgs: OrgService;
  let projects: ProjectService;
  let users: UserService;
  let reports: ReportService;

  async function admin(sql: string): Promise<void> {
    const client = new Client({ connectionString: adminUrl() });
    await client.connect();
    await client.query(sql);
    await client.end();
  }

  const user = async (label: string) =>
    (await pool.query(`INSERT INTO users (name, email, handle) VALUES ($1, $2, $3) RETURNING id`, [label, `${label}-${randomUUID()}@x.io`, `${label}-${randomUUID().slice(0, 8)}`]))
      .rows[0].id as string;
  const org = async () => (await pool.query(`INSERT INTO orgs (name, slug) VALUES ('o', $1) RETURNING id`, [randomUUID()])).rows[0].id as string;
  const join_ = (orgId: string, userId: string, role: string) => pool.query(`INSERT INTO org_members (org_id, user_id, role) VALUES ($1, $2, $3)`, [orgId, userId, role]);
  const project = async (orgId: string) => (await pool.query(`INSERT INTO projects (org_id, name) VALUES ($1, 'p') RETURNING id`, [orgId])).rows[0].id as string;
  const customRole = async (orgId: string) => (await pool.query(`INSERT INTO roles (org_id, name, scope) VALUES ($1, $2, 'org') RETURNING id`, [orgId, randomUUID()])).rows[0].id as string;
  const roleOf = async (orgId: string, userId: string) => (await pool.query(`SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2`, [orgId, userId])).rows[0]?.role;

  beforeAll(async () => {
    await admin(`CREATE DATABASE ${name} TEMPLATE ${new URL(url!).pathname.slice(1)}`);
    pool = new Pool({ connectionString: Object.assign(new URL(url!), { pathname: `/${name}` }).toString() });
    for (const file of readdirSync(MIGRATIONS).sort()) await pool.query(readFileSync(join(MIGRATIONS, file), 'utf8'));
    roles = new RoleService(pool);
    orgs = new OrgService(pool, roles);
    projects = new ProjectService(pool);
    users = new UserService(pool);
    reports = new ReportService(pool);
  });

  afterAll(async () => {
    await pool?.end();
    await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });

  describe('role escalation', () => {
    it('stops a Lead making themselves admin', async () => {
      const [orgId, lead, boss] = [await org(), await user('lead'), await user('boss')];
      await join_(orgId, lead, 'lead');
      await join_(orgId, boss, 'admin');
      await expect(orgs.updateMember(orgId, lead, { role: 'admin' }, lead)).rejects.toThrow('permissions you do not hold');
      expect(await roleOf(orgId, lead)).toBe('lead');
    });

    it('stops a Lead granting a custom role stronger than their own', async () => {
      const [orgId, lead, dev] = [await org(), await user('lead'), await user('dev')];
      await join_(orgId, lead, 'lead');
      await join_(orgId, dev, 'developer');
      const strong = await customRole(orgId);
      await roles.setRolePermissions(orgId, strong, ['org:manage']);
      await expect(orgs.updateMember(orgId, dev, { role: 'developer', roleId: strong }, lead)).rejects.toThrow('permissions you do not hold');
    });

    it('stops a Lead changing an admin', async () => {
      const [orgId, lead, boss, other] = [await org(), await user('lead'), await user('boss'), await user('other')];
      await join_(orgId, lead, 'lead');
      await join_(orgId, boss, 'admin');
      await join_(orgId, other, 'admin');
      await expect(orgs.updateMember(orgId, boss, { role: 'developer' }, lead)).rejects.toThrow('Only an admin');
    });

    it('lets a Lead manage a developer', async () => {
      const [orgId, lead, dev] = [await org(), await user('lead'), await user('dev')];
      await join_(orgId, lead, 'lead');
      await join_(orgId, dev, 'developer');
      await orgs.updateMember(orgId, dev, { role: 'lead' }, lead);
      expect(await roleOf(orgId, dev)).toBe('lead');
    });
  });

  describe('last admin', () => {
    it('refuses to demote or remove the only admin', async () => {
      const [orgId, boss] = [await org(), await user('boss')];
      await join_(orgId, boss, 'admin');
      await expect(orgs.updateMember(orgId, boss, { role: 'lead' }, boss)).rejects.toThrow('at least one admin');
      await expect(orgs.removeMember(orgId, boss)).rejects.toThrow('at least one admin');
      expect(await roleOf(orgId, boss)).toBe('admin');
    });

    it('lets exactly one of two admins demoting each other win', async () => {
      const [orgId, a, b] = [await org(), await user('a'), await user('b')];
      await join_(orgId, a, 'admin');
      await join_(orgId, b, 'admin');
      const results = await Promise.allSettled([orgs.updateMember(orgId, a, { role: 'lead' }, b), orgs.updateMember(orgId, b, { role: 'lead' }, a)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    });
  });

  describe('roles across orgs', () => {
    it("stops an admin of one org touching another org's role, through every route", async () => {
      const [mine, theirs] = [await org(), await org()];
      const victim = await customRole(theirs);
      await expect(roles.update(mine, victim, { name: 'x' })).rejects.toThrow('Role not found');
      await expect(roles.remove(mine, victim)).rejects.toThrow('Role not found');
      await expect(roles.setRolePermissions(mine, victim, ['org:manage'])).rejects.toThrow('Role not found');
      await expect(roles.getRolePermissionKeysInOrg(mine, victim)).rejects.toThrow('Role not found');
    });
  });

  describe('leaving an org', () => {
    it('removes team and project access with the membership', async () => {
      const [orgId, boss, leaver] = [await org(), await user('boss'), await user('leaver')];
      await join_(orgId, boss, 'admin');
      await join_(orgId, leaver, 'developer');
      const projectId = await project(orgId);
      const teamId = (await pool.query(`INSERT INTO teams (org_id, name) VALUES ($1, 't') RETURNING id`, [orgId])).rows[0].id;
      await pool.query(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [teamId, leaver]);
      await pool.query(`INSERT INTO project_teams (project_id, team_id, role) VALUES ($1, $2, 'Dev')`, [projectId, teamId]);
      await pool.query(`INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'Dev')`, [projectId, leaver]);

      await orgs.removeMember(orgId, leaver);

      expect(await roles.getEffectivePermissions(leaver, { orgId, projectId })).toEqual(new Set());
    });
  });

  describe('project access floor', () => {
    it('gives an external member with no role project:read, and a stranger nothing', async () => {
      const [orgId, external, stranger] = [await org(), await user('ext'), await user('stranger')];
      const projectId = await project(orgId);
      await pool.query(`INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'Guest')`, [projectId, external]);

      expect(await roles.getEffectivePermissions(external, { orgId, projectId })).toEqual(new Set(['project:read']));
      expect(await roles.getEffectivePermissions(stranger, { orgId, projectId })).toEqual(new Set());
    });
  });

  describe('list endpoints', () => {
    it("hides other tenants' orgs and projects", async () => {
      const [mine, theirs, me] = [await org(), await org(), await user('me')];
      await join_(mine, me, 'developer');
      const [own, foreign] = [await project(mine), await project(theirs)];

      expect((await orgs.findAll({}, me)).items.map((o) => o.id)).toEqual([mine]);
      const visible = (await projects.findAll({}, me)).items.map((p) => p.id);
      expect(visible).toContain(own);
      expect(visible).not.toContain(foreign);
      expect((await projects.findAll({ orgId: theirs }, me)).items).toEqual([]);
    });

    it('shows an external collaborator the project they were invited to', async () => {
      const [theirs, me] = [await org(), await user('me')];
      const foreign = await project(theirs);
      await pool.query(`INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'Guest')`, [foreign, me]);
      expect((await projects.findAll({}, me)).items.map((p) => p.id)).toEqual([foreign]);
    });
  });

  describe('users', () => {
    it('searches colleagues freely, strangers only by exact email or handle', async () => {
      const [orgId, me, colleague] = [await org(), await user('searcher'), await user('colleague')];
      await join_(orgId, me, 'developer');
      await join_(orgId, colleague, 'developer');
      const stranger = await pool.query(`INSERT INTO users (name, email, handle) VALUES ('Secret', $1, $2) RETURNING id, email, handle`, [`secret-${randomUUID()}@x.io`, `secret-${randomUUID().slice(0, 8)}`]);
      const ids = async (search?: string) => (await users.findAll({ search }, me)).items.map((u) => u.id);

      expect(await ids('colleague')).toContain(colleague);
      expect(await ids('Secret')).toEqual([]);
      expect(await ids('@x.io')).not.toContain(stranger.rows[0].id);
      expect(await ids()).not.toContain(stranger.rows[0].id);
      expect(await ids(stranger.rows[0].email.toUpperCase())).toEqual([stranger.rows[0].id]);
      expect(await ids(stranger.rows[0].handle)).toEqual([stranger.rows[0].id]);
    });

    it("reads a stranger's id as not found, and a colleague's as found", async () => {
      const [orgId, me, colleague, stranger] = [await org(), await user('me'), await user('c'), await user('s')];
      await join_(orgId, me, 'developer');
      await join_(orgId, colleague, 'developer');
      await expect(users.findVisible(colleague, me)).resolves.toMatchObject({ id: colleague });
      await expect(users.findVisible(stranger, me)).rejects.toThrow('User not found');
    });
  });

  describe('reports', () => {
    it("refuses a project from another org, and reads one org's reports", async () => {
      const [mine, theirs] = [await org(), await org()];
      const foreign = await project(theirs);
      await expect(reports.create({ orgId: mine, type: 'usage', projectId: foreign })).rejects.toThrow('Project not found');
      await reports.create({ orgId: theirs, type: 'usage' });
      expect(await reports.findAll(mine)).toEqual([]);
    });
  });

  describe('billing', () => {
    const payments = { createSubscription: async () => ({ id: 'sub-new' }), cancelSubscription: async () => undefined, createPlan: async () => ({ id: 'rp' }) };
    const shared = { loadBillingState: async () => undefined };
    let billing: BillingService;
    let planId: string;

    beforeAll(async () => {
      billing = new BillingService(pool, payments as never, shared as never);
      planId = (await pool.query(`SELECT id FROM plans LIMIT 1`)).rows[0].id;
    });

    const subscribe = async (status: string) => {
      const orgId = await org();
      const subscriptionId = randomUUID();
      await pool.query(
        `INSERT INTO subscriptions (org_id, plan_id, razorpay_subscription_id, status, token_allowance_used) VALUES ($1, $2, $3, $4, 500)`,
        [orgId, planId, subscriptionId, status],
      );
      return { orgId, subscriptionId };
    };
    const sub = async (orgId: string) => (await pool.query(`SELECT * FROM subscriptions WHERE org_id = $1`, [orgId])).rows[0];
    const event = (name: string, subscriptionId: string) =>
      ({ event: name, payload: { subscription: { entity: { id: subscriptionId } } }, contains: [], created_at: 0 }) as never;

    it('starts a new allowance on each charge', async () => {
      const { orgId, subscriptionId } = await subscribe('active');
      await billing.handleWebhookEvent(event('subscription.charged', subscriptionId), randomUUID());
      expect(await sub(orgId)).toMatchObject({ status: 'active', token_allowance_used: '0' });
    });

    it('applies a redelivered event once', async () => {
      const { orgId, subscriptionId } = await subscribe('active');
      const id = randomUUID();
      await billing.handleWebhookEvent(event('subscription.charged', subscriptionId), id);
      await pool.query(`UPDATE subscriptions SET token_allowance_used = 77 WHERE org_id = $1`, [orgId]);
      await billing.handleWebhookEvent(event('subscription.charged', subscriptionId), id);
      expect((await sub(orgId)).token_allowance_used).toBe('77');
    });

    it('does not let a late activation revive a cancelled subscription', async () => {
      const { orgId, subscriptionId } = await subscribe('cancelled');
      await billing.handleWebhookEvent(event('subscription.activated', subscriptionId), randomUUID());
      expect((await sub(orgId)).status).toBe('cancelled');
    });

    it('holds a changed plan inactive until Razorpay confirms it', async () => {
      const { orgId } = await subscribe('active');
      await billing.changePlan(orgId, { planId });
      expect(await sub(orgId)).toMatchObject({ status: 'inactive', razorpay_subscription_id: 'sub-new' });
    });

    it('gives an org one trial, even after cancelling', async () => {
      const orgId = await org();
      await billing.startTrial(orgId, { planId });
      await pool.query(`UPDATE subscriptions SET status = 'cancelled' WHERE org_id = $1`, [orgId]);
      await expect(billing.startTrial(orgId, { planId })).rejects.toThrow('already used its trial');
    });
  });

  describe('slack bindings', () => {
    const install = async (orgId: string, teamId: string) =>
      (await pool.query(`INSERT INTO slack_installations (org_id, team_id, bot_user_id, bot_access_token_encrypted) VALUES ($1, $2, 'b', 'e') RETURNING id`, [orgId, teamId])).rows[0].id as string;

    it("can't be displaced by another org binding the same channel id", async () => {
      const [mine, theirs] = [await org(), await org()];
      const [myProject, theirProject] = [await project(mine), await project(theirs)];
      const [myInstall, theirInstall] = [await install(mine, 'T-MINE'), await install(theirs, 'T-THEIRS')];
      const bind = (projectId: string, installation: string) =>
        pool.query(
          `INSERT INTO slack_channel_projects (channel_id, project_id, slack_installation_id) VALUES ('C1', $1, $2)
           ON CONFLICT (slack_installation_id, channel_id) DO UPDATE SET project_id = $1`,
          [projectId, installation],
        );
      await bind(myProject, myInstall);
      await bind(theirProject, theirInstall);

      const resolved = await pool.query(
        `SELECT scp.project_id FROM slack_channel_projects scp JOIN slack_installations si ON si.id = scp.slack_installation_id
          WHERE si.team_id = 'T-MINE' AND scp.channel_id = 'C1'`,
      );
      expect(resolved.rows).toEqual([{ project_id: myProject }]);
    });
  });
});
