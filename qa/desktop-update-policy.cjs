'use strict';

const assert = require('node:assert/strict');
const {hasUpdatePublisher} = require('../desktop/updater.cjs');

for (const config of [
  'provider: github',
  'publisherName:\nprovider: github',
  'publisherName: ""',
  'publisherName: []',
  'publisherName:\n  - Voxora\n  - null',
  'publisherName: Voxora\npublisherName:',
]) assert.equal(hasUpdatePublisher(config), false, config);

assert.ok(hasUpdatePublisher('publisherName: "Voxora"'));
assert.ok(hasUpdatePublisher('publisherName:\n  - Voxora\n  - Voxora Software'));
console.log('Windows update policy: publisher is required and must have a valid name.');
