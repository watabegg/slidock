import { WorkerError } from './errors.js';
import type { PublicationStore } from './ports.js';

export function isRevision(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

export async function isCommitted(
  publications: PublicationStore,
  deckId: string,
  revision: string,
): Promise<boolean> {
  try {
    return (await publications.hasCommittedRevision(deckId, revision)) === true;
  } catch {
    throw new WorkerError(500, 'commit', 'Could not verify the publication');
  }
}
