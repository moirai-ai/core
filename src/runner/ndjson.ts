/**
 * Parse a stream of text or byte chunks as newline-delimited JSON, yielding one parsed value
 * per complete line. Blank lines are skipped; a trailing partial line (no final newline) is
 * flushed at end of stream. This is the transport under `claude --output-format stream-json`.
 */
export async function* parseNdjson(
  source: AsyncIterable<string | Uint8Array>,
): AsyncGenerator<unknown> {
  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of source) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });

    let newlineIndex = buffer.indexOf('\n');

    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);

      if (line !== '') {
        const value: unknown = JSON.parse(line);
        yield value;
      }

      newlineIndex = buffer.indexOf('\n');
    }
  }

  buffer += decoder.decode();
  const rest = buffer.trim();

  if (rest !== '') {
    const value: unknown = JSON.parse(rest);
    yield value;
  }
}
