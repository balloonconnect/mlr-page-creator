import type { Page } from 'playwright-core';
import crypto from 'node:crypto';
import { collectCandidates, withOccurrence, type Candidate } from '../../src/shared/pagescripts';
export { collectCandidates, detectOverlays, domSignature, withOccurrence } from '../../src/shared/pagescripts';
export type { Candidate } from '../../src/shared/pagescripts';

export const sha = (b: Buffer) => crypto.createHash('sha1').update(b).digest('hex');

export async function recollect(page: Page, isMobile: boolean): Promise<Candidate[]> {
  return withOccurrence(await page.evaluate(collectCandidates, isMobile));
}
