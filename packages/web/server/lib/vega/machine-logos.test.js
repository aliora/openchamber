import { describe, expect, it, vi } from 'vitest';

import { createMachineLogos, findMachineLogo } from './machine-logos.js';

const settings = {
  hostLogos: { 'server:one': 'icon:board', 'label:garden house': 'dot:blue', 'server:two': 'letter', 'label:empty': '' },
  hostLabels: { 'server:one': 'Shed', 'server:two': 'Cellar' },
};
const find = (machine) => findMachineLogo(machine, settings);

describe('findMachineLogo', () => {
  it('goes by the id of the server before the name', () => {
    expect(find({ id: 'a', label: 'Garden House', serverId: 'one' })).toBe('icon:board');
  });

  it('finds a machine by its name, however it is written', () => {
    expect(find({ id: 'a', label: '  Garden   HOUSE ' })).toBe('dot:blue');
    expect(find({ id: 'a', label: 'shed' })).toBe('icon:board');
    expect(find({ id: 'cellar', label: 'Another name' })).toBe('letter');
  });

  it('says default for a machine without a choice', () => {
    expect(find({ id: 'a', label: 'Attic', serverId: 'three' })).toBe('default');
    expect(find({ id: 'a', label: 'Empty' })).toBe('default');
  });
});

describe('createMachineLogos', () => {
  const setup = (answer) => {
    const [onChange, warn] = [vi.fn(), vi.fn()];
    const logos = createMachineLogos({ hosts: { getJson: vi.fn(answer) }, settings: () => settings, onChange, logger: { warn } });
    const connect = async () => {
      logos.hostConnected('h');
      await new Promise((resolve) => setImmediate(resolve));
    };
    return { logos, onChange, warn, connect };
  };
  const machine = { id: 'h', label: 'Attic' };

  it('asks a machine for its id once it is there, and tells only a new one', async () => {
    const { logos, onChange, connect } = setup(async () => ({ serverId: 'two' }));
    expect(logos.logoOf(machine)).toBe('default');
    await connect();
    await connect();
    expect(logos.logoOf(machine)).toBe('letter');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('goes by the name with a machine that has no id or does not answer', async () => {
    const old = setup(async () => ({ version: '1' }));
    await old.connect();
    expect(old.logos.logoOf({ id: 'h', label: 'Shed' })).toBe('icon:board');
    const silent = setup(async () => { throw new Error('unreachable'); });
    await silent.connect();
    expect(silent.logos.logoOf({ id: 'h', label: 'Shed' })).toBe('icon:board');
    expect(silent.warn).toHaveBeenCalledTimes(1);
  });
});
