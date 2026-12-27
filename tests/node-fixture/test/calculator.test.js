import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abs } from '../src/calculator.js';
test('positive and negative values', () => { assert.equal(abs(2), 2); assert.equal(abs(-2), 2); });
