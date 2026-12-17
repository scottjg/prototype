import { cadHelp } from './cad-api.mjs';
export const finishes = {
  porcelain: '#d5dedb',
  sage: '#679681',
  ocean: '#547797',
  graphite: '#384044',
};
export const syntax = { script: cadHelp, colors: Object.keys(finishes) };
export function validateProgram(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw Error('Expected a CAD program.');
  for (const k of Object.keys(p))
    if (!['color', 'params', 'script'].includes(k)) throw Error('Unknown field ' + k);
  const { color = 'porcelain', params = {}, script } = p;
  if (typeof color !== 'string' || !Object.hasOwn(finishes, color))
    throw Error('Choose porcelain, sage, ocean or graphite.');
  if (
    !params ||
    typeof params !== 'object' ||
    Array.isArray(params) ||
    Object.keys(params).length > 16
  )
    throw Error('Use up to 16 numeric parameters.');
  for (const [k, v] of Object.entries(params)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(k) || !Number.isFinite(v))
      throw Error('Use named numeric parameters.');
  }
  if (typeof script !== 'string' || !script.trim() || script.length > 16000)
    throw Error('Write a JavaScript design of up to 16,000 characters.');
  return structuredClone({ color, params, script });
}
