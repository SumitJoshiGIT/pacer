import { computeBlastRadius } from './blast-radius';

const edge = (fromPath: string, toPath: string) => ({ fromPath, toPath });

describe('computeBlastRadius', () => {
  it('lists direct importers at depth 1 and transitive importers further out, each once at its shortest distance', () => {
    const result = computeBlastRadius(
      [edge('api.ts', 'core.ts'), edge('web.ts', 'api.ts'), edge('web.ts', 'core.ts'), edge('cli.ts', 'api.ts'), edge('core.ts', 'util.ts')],
      'core.ts',
    );

    expect(result.dependents).toEqual([
      { path: 'api.ts', depth: 1, via: 'core.ts' },
      { path: 'web.ts', depth: 1, via: 'core.ts' },
      { path: 'cli.ts', depth: 2, via: 'api.ts' },
    ]);
    expect(result.dependencies).toEqual(['util.ts']);
    expect(result.truncated).toBe(false);
  });

  it('survives cycles and ignores self-edges', () => {
    const result = computeBlastRadius([edge('a.ts', 'b.ts'), edge('b.ts', 'a.ts'), edge('a.ts', 'a.ts')], 'a.ts');

    expect(result.dependents).toEqual([{ path: 'b.ts', depth: 1, via: 'a.ts' }]);
    expect(result.dependencies).toEqual(['b.ts']);
  });

  it('returns an empty radius for a file nothing imports', () => {
    expect(computeBlastRadius([edge('a.ts', 'b.ts')], 'a.ts')).toEqual({ path: 'a.ts', dependencies: ['b.ts'], dependents: [], truncated: false });
  });

  it('stops at maxDepth and says so when more was reachable', () => {
    const result = computeBlastRadius([edge('b.ts', 'a.ts'), edge('c.ts', 'b.ts'), edge('d.ts', 'c.ts')], 'a.ts', 2);

    expect(result.dependents.map((d) => d.path)).toEqual(['b.ts', 'c.ts']);
    expect(result.truncated).toBe(true);
  });
});
