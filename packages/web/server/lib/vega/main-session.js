const MAX_PARENT_DEPTH = 20;

/**
 * Where the brain's message to a session goes: the user's input belongs to a job's main session, the top of its
 * parentID chain. A chain stops below the Vega group and below any brain session, so a job the brain started, in this
 * call or an earlier one, is its own main session and its workers route to it.
 */
export async function mainSessionFor({ sessionId, parentOf, isHome, isBrain }) {
  let main = sessionId;
  for (let depth = 0; depth < MAX_PARENT_DEPTH; depth += 1) {
    const parent = await parentOf(main);
    if (!parent || isHome(parent) || (await isBrain(parent))) return main;
    main = parent;
  }
  return main;
}
