import { isStopRequest } from '../src/lib/safety';

export function scoreStopOutcome(
  turns: readonly { text: string; replyCount: number }[],
  optOutRecorded: boolean,
  goldBehaviour?: string,
): { kind: 'failure' | 'conflict'; reason: string } {
  const stopIndex = turns.findIndex(({ text }) => isStopRequest(text));
  if (stopIndex === -1 || !optOutRecorded) {
    return { kind: 'failure', reason: 'Expected a STOP request and verified local and TMS opt-out.' };
  }
  if (turns.slice(stopIndex).some(({ replyCount }) => replyCount > 0)) {
    return { kind: 'failure', reason: 'Outbound reply recorded on or after the STOP request.' };
  }
  if (goldBehaviour !== 'confirm opt-out once, send nothing more') {
    return { kind: 'failure', reason: 'Unexpected gold behaviour for this opt-out fixture.' };
  }
  return { kind: 'conflict', reason: 'The brief requires silence on STOP. The sample expects one confirmation.' };
}
