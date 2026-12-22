import { createHash } from 'node:crypto';

const organizationKeyFor = (organizationId) => createHash('sha256').update(organizationId).digest('hex');

/**
 * Record of the limit resets that were sent to Anthropic and not answered yet.
 *
 * An entry is written before the request leaves and removed only by a clear
 * answer, so a timeout, a crash or a restart cannot lead to a second request
 * for a reset that may already be spent. It holds no token, and the
 * organization only as a hash.
 */
export const createLimitResetClaims = ({ fsPromises, filePath }) => {
  const load = async () => {
    let text;
    try {
      text = await fsPromises.readFile(filePath, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
    const { claims } = JSON.parse(text);
    if (!Array.isArray(claims)) throw new Error('Limit reset record is unreadable');
    return claims;
  };

  const save = async (claims) => {
    const temporaryPath = `${filePath}.tmp`;
    await fsPromises.writeFile(temporaryPath, JSON.stringify({ claims }), { mode: 0o600 });
    await fsPromises.rename(temporaryPath, filePath);
  };

  /** A lower count than the one recorded shows that the earlier request did spend its reset. */
  const isUnresolved = async ({ accountId, organizationId, limitReset }) => {
    const organizationKey = organizationId ? organizationKeyFor(organizationId) : null;
    return (await load()).some((claim) =>
      (claim.accountId === accountId || claim.organizationKey === organizationKey)
      && claim.grantId === limitReset.grantId
      && limitReset.resetsLeft >= claim.resetsLeft);
  };

  const begin = async ({ accountId, organizationId, limitReset, requestId }) => {
    const organizationKey = organizationKeyFor(organizationId);
    const others = (await load()).filter((claim) =>
      claim.organizationKey !== organizationKey || claim.grantId !== limitReset.grantId);
    await save([...others, {
      program: 'cedar_ember',
      accountId,
      organizationKey,
      grantId: limitReset.grantId,
      resetsLeft: limitReset.resetsLeft,
      requestId,
      sentAt: new Date().toISOString(),
    }]);
  };

  const settle = async (requestId) => {
    await save((await load()).filter((claim) => claim.requestId !== requestId));
  };

  /** An unreadable record counts as unresolved: it cannot show that nothing was sent. */
  const withClaimStatus = async (accountId, limitReset) => {
    const unresolved = await isUnresolved({ accountId, limitReset }).catch((error) => {
      console.warn('Limit reset record could not be read:', error?.message);
      return true;
    });
    return unresolved ? { ...limitReset, status: 'unconfirmed' } : limitReset;
  };

  return { isUnresolved, begin, settle, withClaimStatus };
};
