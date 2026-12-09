/** Stable JSON for identities and fingerprints; finite values only. */
export function stableStringify(value: unknown): string {
  const ancestors = new Set<object>();
  const encode = (input: unknown): string => {
    if (input === null) return 'null';
    if (typeof input === 'string' || typeof input === 'boolean') return JSON.stringify(input);
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) throw new TypeError('EXPERIMENT_NONFINITE_JSON_VALUE');
      return JSON.stringify(input);
    }
    if (typeof input !== 'object') throw new TypeError('EXPERIMENT_UNSUPPORTED_JSON_VALUE');
    if (ancestors.has(input)) throw new TypeError('EXPERIMENT_CYCLIC_JSON_VALUE');
    ancestors.add(input);
    try {
      if (Array.isArray(input)) return `[${Array.from(input, encode).join(',')}]`;
      const prototype = Object.getPrototypeOf(input);
      if (prototype !== Object.prototype && prototype !== null) throw new TypeError('EXPERIMENT_UNSUPPORTED_JSON_OBJECT');
      return `{${Object.keys(input).sort().filter(key => (input as Record<string, unknown>)[key] !== undefined)
        .map(key => `${JSON.stringify(key)}:${encode((input as Record<string, unknown>)[key])}`).join(',')}}`;
    } finally {
      ancestors.delete(input);
    }
  };
  return encode(value);
}

export async function sha256Text(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('EXPERIMENT_SECURE_CONTEXT_REQUIRED');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
