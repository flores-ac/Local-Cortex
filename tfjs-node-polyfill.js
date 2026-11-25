/**
 * Polyfill for Node.js util.isNullOrUndefined()
 * Removed in Node.js v14+; still required by @tensorflow/tfjs-node.
 */

import { createRequire } from 'module';
const require = createRequire(import.meta.url);

const util = require('util');

if (typeof util.isNullOrUndefined !== 'function') {
  util.isNullOrUndefined = function (value) {
    return value === null || value === undefined;
  };
}
