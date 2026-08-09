import { parseNdjson } from '../../src/runner/ndjson.js';

async function* chunks(...parts: string[]): AsyncGenerator<string> {
  for (const part of parts) yield part;
}

async function collect(source: AsyncIterable<unknown>): Promise<unknown[]> {
  const values: unknown[] = [];
  for await (const value of source) values.push(value);
  return values;
}

describe('parseNdjson', () => {
  it('parses lines split across chunks, flushing a trailing partial line', async () => {
    const values = await collect(parseNdjson(chunks('{"a":1}\n{"b":', '2}\n', '{"c":3}')));
    expect(values).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }]);
  });

  it('skips blank lines', async () => {
    const values = await collect(parseNdjson(chunks('{"a":1}\n\n\n{"b":2}\n')));
    expect(values).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('decodes byte chunks split mid-line', async () => {
    async function* bytes(): AsyncGenerator<Uint8Array> {
      const encoder = new TextEncoder();
      yield encoder.encode('{"x":');
      yield encoder.encode('42}\n');
    }

    expect(await collect(parseNdjson(bytes()))).toEqual([{ x: 42 }]);
  });
});
