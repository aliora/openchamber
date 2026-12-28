const DEFAULT_LOGO = 'default';

// The same form in which OpenChamber writes a `label:` key.
const normalized = (label) => String(label ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** The logo the owner gave a machine in OpenChamber, found by its server id or else by its name. */
export function findMachineLogo({ id, label, serverId }, { hostLogos, hostLabels }) {
  const names = [normalized(label), normalized(id)];
  const keys = [
    ...(serverId ? [`server:${serverId}`] : []),
    // A machine under a `server:` key is known to its owner by the name in `hostLabels`.
    ...names.flatMap((name) => Object.keys(hostLabels).filter((key) => normalized(hostLabels[key]) === name)),
    ...names.map((name) => `label:${name}`),
  ];
  return keys.map((key) => hostLogos[key]).find(Boolean) ?? DEFAULT_LOGO;
}

/**
 * Which logo each machine has. The logos are kept by server id, which the hosts file does not name, so every
 * machine is asked for its own; until it has answered, its name decides. `onChange` tells that a logo is another one.
 */
export function createMachineLogos({ hosts, settings, onChange, logger = console }) {
  const serverIds = new Map();

  const learn = async (hostId) => {
    try {
      const { serverId } = await hosts.getJson(hostId, '/api/version');
      if (!serverId || serverIds.get(hostId) === serverId) return;
      serverIds.set(hostId, serverId);
      onChange();
    } catch (error) {
      logger.warn('[vega] the id of a machine was not read:', error.message);
    }
  };

  return {
    /** A machine that is back may be another one behind the same address. */
    hostConnected: (hostId) => void learn(hostId),
    logoOf({ id, label }) {
      return findMachineLogo({ id, label, serverId: serverIds.get(id) }, settings());
    },
  };
}
