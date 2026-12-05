// Argument validation for the JSON Schema subset the DSH tool registry accepts:
// one scalar `type`, object `properties` / `required` / boolean `additionalProperties`,
// array `items`, scalar `enum`. Annotations such as `description` are ignored.

/**
 * @param {object} schema
 * @param {unknown} value
 * @param {string} [path]
 * @returns {string[]} violations, empty when the value is valid
 */
export function validate(schema, value, path = '') {
  const at = path || 'arguments'
  const out = []
  if (schema.enum && !schema.enum.includes(value)) {
    out.push(`${at} must be one of ${schema.enum.map(v => JSON.stringify(v)).join(', ')}`)
    return out
  }
  switch (schema.type) {
    case 'object': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return [`${at} must be an object`]
      for (const key of schema.required ?? []) {
        if (value[key] === undefined) out.push(`${path ? `${path}.` : ''}${key} is required`)
      }
      for (const [key, v] of Object.entries(value)) {
        const sub = schema.properties?.[key]
        if (sub) { if (v !== undefined) out.push(...validate(sub, v, path ? `${path}.${key}` : key)) }
        else if (schema.additionalProperties === false) out.push(`${path ? `${path}.` : ''}${key} is not a known parameter`)
      }
      return out
    }
    case 'array':
      if (!Array.isArray(value)) return [`${at} must be an array`]
      if (schema.items) value.forEach((v, i) => out.push(...validate(schema.items, v, `${at}[${i}]`)))
      return out
    case 'string': return typeof value === 'string' ? out : [`${at} must be a string`]
    case 'integer': return Number.isInteger(value) ? out : [`${at} must be an integer`]
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? out : [`${at} must be a number`]
    case 'boolean': return typeof value === 'boolean' ? out : [`${at} must be a boolean`]
    default: return out
  }
}

/** Small helpers so tool schemas stay readable. */
export const S = {
  obj: (properties, required = [], extra = {}) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false, ...extra }),
  str: (description, extra = {}) => ({ type: 'string', description, ...extra }),
  int: (description) => ({ type: 'integer', description }),
  num: (description) => ({ type: 'number', description }),
  bool: (description) => ({ type: 'boolean', description }),
  arr: (items, description) => ({ type: 'array', items, description }),
  enum: (values, description) => ({ type: 'string', enum: values, description }),
}
