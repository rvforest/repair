const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepare } = require('./options.cjs');

const dir = '/test/temporary';
const config = '/test/existing-profile';

test('default runs use temporary history and put no-write before forwarded separator', () => {
  const result = prepare('live', ['--', '--save'], { PROMPTFOO_CONFIG_DIR: config }, dir);
  assert.equal(result.env.PROMPTFOO_CONFIG_DIR, `${dir}/promptfoo`);
  assert.ok(result.args.indexOf('--no-write') < result.args.indexOf('--'));
  assert.equal(result.args.at(-1), '--save');
});

test('save uses the viewer profile, leaves forwarded values intact and does not pass no-write', () => {
  const result = prepare('live', ['--save', '--description', '--save'], { PROMPTFOO_CONFIG_DIR: config }, dir);
  assert.equal(result.env.PROMPTFOO_CONFIG_DIR, config);
  assert.deepEqual(result.args.slice(-2), ['--description', '--save']);
  assert.ok(!result.args.includes('--no-write'));
  assert.equal(prepare('live', ['--save'], {}, dir).env.PROMPTFOO_CONFIG_DIR, undefined);
});

test('forwarded values are not consumed as wrapper flags', () => {
  const result = prepare('live', ['--description', '--save'], {}, dir);
  assert.deepEqual(result.args.slice(-2), ['--description', '--save']);
  assert.equal(result.env.PROMPTFOO_CONFIG_DIR, `${dir}/promptfoo`);
});

test('save rejects fixtures, CI providers and conflicting no-write', () => {
  assert.throws(() => prepare('fixture', ['--save'], {}, dir), /outside CI/);
  for (const name of ['CI', 'CIRCLECI', 'GITLAB_CI', 'TEAMCITY_VERSION']) {
    assert.throws(() => prepare('live', ['--save'], { [name]: 'true' }, dir), /outside CI/);
  }
  assert.throws(() => prepare('live', ['--save', '--no-write'], {}, dir), /cannot be combined/);
  assert.doesNotThrow(() => prepare('live', ['--save', '--', '--no-write'], {}, dir));
  assert.doesNotThrow(() => prepare('live', ['--save', '--description', '--no-write'], {}, dir));
});
