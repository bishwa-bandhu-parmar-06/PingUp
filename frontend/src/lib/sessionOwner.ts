/** The signed-in account id, remembered so the session-end handler can clear that account's phone-only state. */
let owner: string | null = null;
export const setSessionOwner = (id: string | null) => { owner = id; };
/** Returns it once and forgets it. */
export function takeSessionOwner(): string | null {
  const id = owner;
  owner = null;
  return id;
}
