import { type z } from 'zod';

import { ValidationError } from './errors/index.js';

interface Issue {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

/**
 * Validate `data` against a Zod `schema`, returning the parsed (and defaulted) value.
 * On failure a {@link ValidationError} is thrown with a human-readable, path-annotated
 * message prefixed by `source` (typically the file name).
 */
export function validate<Schema extends z.ZodType>(
  schema: Schema,
  data: unknown,
  source: string,
): z.infer<Schema> {
  const result = schema.safeParse(data);

  if (!result.success) {
    throw new ValidationError(formatIssues(source, result.error.issues));
  }

  return result.data;
}

function formatIssues(source: string, issues: readonly Issue[]): string {
  const lines = issues.map((issue) => `  - ${formatPath(issue.path)}: ${issue.message}`);
  return `${source}: ${issues.length} validation error(s)\n${lines.join('\n')}`;
}

function formatPath(path: ReadonlyArray<PropertyKey>): string {
  let result = '';

  for (const segment of path) {
    if (typeof segment === 'number') {
      result += `[${segment}]`;
    } else if (result === '') {
      result += String(segment);
    } else {
      result += `.${String(segment)}`;
    }
  }

  return result === '' ? '(root)' : result;
}
