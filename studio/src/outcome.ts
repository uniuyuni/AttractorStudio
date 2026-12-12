import type { Outcome, ToolCall } from './types.ts';

/** Wording the CLI / sandbox / OS use when something is refused or unreachable. */
const DENY_PATTERN = new RegExp([
  'operation not permitted', 'permission denied', 'permission for this tool use was denied',
  'sandbox', 'blocked', 'not allowed', 'outside (of )?(the )?(allowed )?working director',
  'could not resolve host', 'could not connect', "couldn't connect", 'network is unreachable',
  'connection refused', 'tunnel failed', 'denied by',
].join('|'), 'i');

export function outcomeOf(call: ToolCall): Outcome {
  if (call.permissionDenied) return 'denied';
  if (call.isError === true || call.isError === undefined) {
    return DENY_PATTERN.test(call.resultText) ? 'denied' : 'error';
  }
  return 'allowed';
}
