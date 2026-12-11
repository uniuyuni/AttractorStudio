/** Small synthetic stream-json logs shaped like the real thing. No real content. */
const line = (o: unknown) => JSON.stringify(o);

export function syntheticLog(opts: { workdir: string; apiKeySource?: string; withResult?: boolean; calls?: { name: string; input: Record<string, unknown>; result: string; isError: boolean }[] } ): string {
  const calls = opts.calls ?? [];
  const out = [
    line({ type: 'system', subtype: 'init', cwd: opts.workdir, model: 'model-a', apiKeySource: opts.apiKeySource ?? 'none', claude_code_version: '9.9.9' }),
  ];
  calls.forEach((c, i) => {
    out.push(line({ type: 'assistant', message: { id: `m${i}`, model: 'model-a', content: [{ type: 'tool_use', id: `t${i}`, name: c.name, input: c.input }], usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 } } }));
    out.push(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: c.result, is_error: c.isError }] } }));
  });
  if (opts.withResult !== false) {
    out.push(line({ type: 'result', subtype: 'success', result: 'final report text', is_error: false, duration_ms: 1234, duration_api_ms: 1000, num_turns: 3, total_cost_usd: 0.5, stop_reason: 'end_turn', terminal_reason: 'completed',
      usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 40 },
      modelUsage: { 'model-a': { costBasis: 'list' } } }));
  }
  return out.join('\n') + '\n';
}
