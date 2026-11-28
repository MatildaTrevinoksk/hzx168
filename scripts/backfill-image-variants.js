#!/usr/bin/env node
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const { backfillUploadVariants } = require('../src/lib/image');

backfillUploadVariants()
  .then((r) => {
    console.log(JSON.stringify({ done: r.done, skip: r.skip, fail: r.fail, errors: r.errors.slice(0, 10) }));
    if (r.fail) process.exit(1);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
