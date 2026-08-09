import { Adapter } from '../../src/agents/model.js';
import { BinarySource } from '../../src/runner/adapter.js';
import { getAdapter } from '../../src/runner/registry.js';

describe('getAdapter', () => {
  it('returns the Claude adapter for the claude-cli id', () => {
    const adapter = getAdapter(Adapter.ClaudeCli);

    expect(adapter.id).toBe(Adapter.ClaudeCli);
    expect(Object.keys(adapter.capabilities)).toEqual(['models', 'efforts', 'permissionModes']);
  });

  it('exposes a resolveBinary that honors an explicit override', () => {
    const adapter = getAdapter(Adapter.ClaudeCli);

    const result = adapter.resolveBinary({
      binPathOverride: '/opt/claude',
      fileExists: (candidate) => candidate === '/opt/claude',
    });

    expect(result).toEqual({ path: '/opt/claude', source: BinarySource.Override });
  });
});
