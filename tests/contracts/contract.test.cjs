'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const YAML = require('yaml');
const {normalizeProjectName, installerFilename, assertInstallerFilename} = require('../../contracts/installer-naming.cjs');

const root = path.resolve(__dirname, '../..');
const load = name => fs.readFileSync(path.join(root, name), 'utf8');
const json = name => JSON.parse(load(name));
const legacy = json('contracts/legacy-v0.json');
const v1 = json('contracts/v1.json');
const provider = 'ScottyMac52/shared-github-workflows/.github/workflows/';

function parseYaml(text) {
  const document = YAML.parseDocument(text, {uniqueKeys: true, version: '1.2'});
  assert.equal(document.errors.length, 0, document.errors.map(e => e.message).join('\n'));
  return document.toJS();
}

function schemaInputs(spec) {
  const inputs = {};
  for (const set of [...(spec.sets || []).map(name => v1.inputSets[name]), spec.inputs || {}]) {
    assert.ok(set, 'Unknown input set');
    for (const [key, definition] of Object.entries(set)) {
      assert.ok(!Object.hasOwn(inputs, key), 'Duplicate input: ' + key);
      inputs[key] = definition;
    }
  }
  return inputs;
}

function repoPath(value) {
  return typeof value === 'string' && !/[:\\\x00-\x1f]/.test(value) &&
    !value.startsWith('/') && value.split('/').every(s => s !== '' && s !== '.' && s !== '..');
}
function stringList(value, allowEmpty = false) {
  const list = JSON.parse(value);
  assert.ok(Array.isArray(list) && (allowEmpty || list.length > 0) &&
    list.every(item => typeof item === 'string' && item.trim()), 'Expected JSON array of nonempty strings');
  assert.equal(new Set(list).size, list.length, 'Duplicate array entry');
  return list;
}
function checkLiteral(value, input) {
  assert.equal(typeof value, input.type, 'Incorrect input type');
  if (input.type === 'number') {
    assert.ok(Number.isFinite(value), 'Invalid number');
    if (input.min !== undefined) assert.ok(value >= input.min, 'Below minimum');
    if (input.max !== undefined) assert.ok(value <= input.max, 'Above maximum');
  }
  if (input.enum) assert.ok(input.enum.includes(value), 'Invalid enum');
  if (value === '' && !input.required && input.default === '') return;
  switch (input.format) {
    case 'nonempty': assert.ok(value.trim(), 'Empty input'); break;
    case 'project-name': normalizeProjectName(value); break;
    case 'repo-path': assert.ok(repoPath(value), 'Unsafe repository-relative path'); break;
    case 'branch': assert.ok(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) && !value.includes('..') && !value.includes('//') && !value.endsWith('/'), 'Invalid branch'); break;
    case 'commit': assert.match(value, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/); break;
    case 'version': assert.match(value, /^\d+\.\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?$/); break;
    case 'tag': assert.match(value, /^v\d+\.\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?$/); break;
    case 'json-paths': assert.ok(stringList(value).every(repoPath), 'Unsafe path in array'); break;
    case 'json-non-installer-paths':
      assert.ok(stringList(value, true).every(item => repoPath(item) && !/\.exe$/i.test(item)), 'Installer executable must use canonical name output'); break;
    case 'json-non-installer-assets':
      assert.ok(stringList(value, true).every(item => repoPath(item) && !item.includes('/') && !/\.exe$/i.test(item)), 'Installer executable must use canonical name output and assets must be basenames'); break;
    case 'json-strings': stringList(value, true); break;
    case 'json-targets': assert.ok(stringList(value).every(x => ['linux','windows'].includes(x)), 'Unknown deployment target'); break;
    case 'runner-json': {
      const choice = JSON.parse(value);
      if (Array.isArray(choice)) stringList(value);
      else {
        assert.ok(choice && typeof choice === 'object', 'Invalid runner object');
        assert.ok(Object.keys(choice).every(k => ['group','labels'].includes(k)), 'Unknown runner field');
        assert.ok(typeof choice.group === 'string' && choice.group.trim(), 'Missing runner group');
        if (choice.labels !== undefined) {
          if (typeof choice.labels === 'string') assert.ok(choice.labels.trim(), 'Empty runner label');
          else stringList(JSON.stringify(choice.labels));
        }
      }
      break;
    }
    case undefined: break;
    default: assert.fail('Unknown input format: ' + input.format);
  }
}

const stageOf = job => v1.workflows[job.uses?.slice(provider.length).split('@')[0]]?.stage;
function checkSource(value, input, jobs, needs) {
  assert.equal(typeof value, 'string', 'Expected needs expression');
  const match = /^\$\{\{\s*needs\.([A-Za-z][\w-]*)\.(result|outputs\.([A-Za-z][\w-]*))\s*\}\}$/.exec(value);
  assert.ok(match, 'Source must be a direct needs result/output, not a literal or arbitrary expression');
  const [, id, kind, output] = match;
  assert.ok(needs.includes(id), 'Missing direct needs dependency');
  assert.ok((input.from.stages || [input.from.stage]).includes(stageOf(jobs[id])), 'Wrong upstream stage');
  if (input.from.result) assert.equal(kind, 'result', 'Expected needs result');
  else {
    assert.equal(output, input.from.output, 'Wrong output');
    const spec = v1.workflows[jobs[id].uses.slice(provider.length).split('@')[0]];
    assert.ok(spec.outputs.includes(output), 'Output not declared');
  }
}
function validateInputs(job, inputs, jobs, needs) {
  for (const [key, value] of Object.entries(job.with || {})) {
    assert.ok(Object.hasOwn(inputs, key), 'Unknown input: ' + key);
    const input = inputs[key];
    if (input.from) checkSource(value, input, jobs, needs);
    else {
      assert.ok(typeof value !== 'string' || !value.includes('${{'), 'Unexpected expression');
      checkLiteral(value, input);
    }
  }
  for (const [key, input] of Object.entries(inputs)) {
    assert.ok(!input.required || Object.hasOwn(job.with || {}, key), 'Missing required input: ' + key);
  }
}

// Static fixture contract only. Future provider workflows must independently
// enforce runtime event/ref/runner, source, artifact and authorization checks.
function validateCaller(caller, proposed) {
  assert.deepEqual(caller.permissions, {contents:'read'}, 'Caller default must be read-only');
  for (const event of ['push','pull_request']) {
    for (const pattern of ['**/*.yml','**/*.yaml']) {
      assert.ok(caller.on?.[event]?.['paths-ignore']?.includes(pattern), 'Missing YAML-only suppression');
    }
  }
  assert.ok(caller.on.workflow_dispatch !== undefined, 'No manual validation trigger');
  assert.ok(caller.jobs && Object.keys(caller.jobs).length > 0, 'Empty caller');
  for (const [id, job] of Object.entries(caller.jobs)) {
    assert.ok(typeof job.uses === 'string' && job.uses.startsWith(provider), 'Not a shared workflow call: ' + id);
    const [file, ref, ...extra] = job.uses.slice(provider.length).split('@');
    assert.equal(extra.length, 0, 'Malformed workflow ref');
    assert.match(ref || '', /^[a-f0-9]{40}$/, 'Workflow must be commit pinned');
    const spec = proposed ? v1.workflows[file] : legacy.workflows[file];
    assert.ok(spec, 'Unknown workflow');
    const inputs = proposed ? schemaInputs(spec) : spec.inputs;
    assert.equal(ref, proposed ? v1.fixtureRef : legacy.providerCommit, 'Unexpected fixture pin');
    for (const key of ['runs-on','steps','continue-on-error']) {
      assert.ok(!Object.hasOwn(job, key), 'Unexpected caller job property: ' + key);
    }
    if (proposed && spec.secrets) {
      const secrets = job.secrets || {};
      assert.ok(typeof secrets === 'object' && !Array.isArray(secrets), 'Explicit secret mapping required');
      for (const [key, value] of Object.entries(secrets)) {
        assert.ok(Object.hasOwn(spec.secrets, key), 'Unknown signing secret');
        assert.match(value, /^\$\{\{\s*secrets\.[A-Za-z_][A-Za-z0-9_]*\s*\}\}$/, 'Invalid secret mapping');
      }
      if (job.with.signing_mode === 'required' || Object.keys(secrets).length) {
        assert.deepEqual(Object.keys(secrets).sort(), Object.keys(spec.secrets).sort(), 'Incomplete signing credentials');
      }
    } else assert.ok(!Object.hasOwn(job, 'secrets'), 'Unexpected caller job property: secrets');
    const needs = job.needs ? [].concat(job.needs) : [];
    assert.ok(needs.every(dep => dep !== id && Object.hasOwn(caller.jobs, dep)), 'Unknown or self dependency');
    validateInputs(job, inputs, caller.jobs, needs);
    if (!proposed) continue;
    assert.deepEqual(job.permissions, {contents:spec.permission}, 'Incorrect least-privilege permission');
    const expectedStages = [...spec.requires];
    if (spec.stage === 'sign' || spec.stage === 'publish') {
      const packageJob = needs.find(dep => stageOf(caller.jobs[dep]) === 'package');
      assert.ok(packageJob, 'Missing package dependency');
      assert.equal(job.with.project_name, caller.jobs[packageJob].with.project_name, 'Project display name must match packaging');
    }
    if (spec.stage === 'publish') {
      const signing = job.with.signing_mode || 'disabled';
      if (signing !== 'disabled') {
        expectedStages.push(...spec.optionalRequires);
        assert.ok(job.with.sign_result, 'Missing signing result');
      } else assert.ok(!job.with.sign_result, 'Unexpected signing result');
      const producer = signing === 'disabled' ? 'package' : 'sign';
      for (const key of ['artifact_id','artifact_digest','installer_name']) {
        const id = needs.find(dep => stageOf(caller.jobs[dep]) === producer);
        assert.ok(job.with[key]?.includes('needs.' + id + '.outputs.'), 'Wrong publication producer');
      }
    }
    assert.deepEqual(needs.map(dep => stageOf(caller.jobs[dep])).sort(), expectedStages.sort(), 'Missing or extra stage dependency');
    if (spec.releaseOnly || spec.stage === 'candidate') {
      const identity = needs.find(dep => stageOf(caller.jobs[dep]) === 'identity');
      const eligible = spec.releaseOnly ? 'true' : 'false';
      assert.equal(job.if, '${{ needs.' + identity + ".outputs.release_eligible == '" + eligible + "' }}", 'Missing release eligibility gate');
    } else assert.ok(!job.if, 'Quality or identity cannot be conditionally bypassed');
  }
}
const fixture = name => parseYaml(load('tests/contracts/fixtures/' + name + '.yml'));
const reject = (mutate, pattern, name = 'python') => {
  const caller = fixture(name); mutate(caller);
  assert.throws(() => validateCaller(caller, true), pattern);
};

test('provider YAML parses and legacy interfaces remain compatible', () => {
  for (const [name, baseline] of Object.entries(legacy.workflows)) {
    const document = parseYaml(load('.github/workflows/' + name));
    const actual = document.on.workflow_call;
    assert.ok(actual, 'Missing workflow_call');
    for (const [key, expected] of Object.entries(baseline.inputs)) {
      const {description, ...rest} = actual.inputs[key] || {};
      assert.deepEqual(rest, expected, name + ': ' + key);
    }
    for (const [key, input] of Object.entries(actual.inputs || {})) {
      if (!Object.hasOwn(baseline.inputs, key)) assert.notEqual(input.required, true, 'New required legacy input');
    }
    for (const id of baseline.jobs) {
      assert.ok(document.jobs[id], 'Removed legacy job: ' + id);
      assert.equal(document.jobs[id].name || id, baseline.jobNames[id], 'Changed legacy check name: ' + id);
      for (const output of baseline.jobOutputs[id]) assert.ok(document.jobs[id].outputs?.[output], 'Removed job output: ' + output);
    }
    for (const key of baseline.outputs) assert.ok(actual.outputs?.[key], 'Removed output: ' + key);
    for (const key of baseline.secrets) assert.ok(actual.secrets?.[key], 'Removed secret: ' + key);
    for (const [key, secret] of Object.entries(actual.secrets || {})) {
      if (!baseline.secrets.includes(key)) assert.notEqual(secret.required, true, 'New required legacy secret');
    }
  }
  const action = parseYaml(load('.github/actions/setup-linux-tools/action.yml'));
  const expected = legacy.actions['setup-linux-tools'];
  assert.equal(action.runs.using, expected.using);
  for (const [name, definition] of Object.entries(expected.inputs)) assert.equal(action.inputs[name].default, definition.default);
  for (const [name, definition] of Object.entries(action.inputs || {})) {
    if (!Object.hasOwn(expected.inputs, name)) assert.notEqual(definition.required, true, 'New required legacy action input');
  }
});
test('README YAML examples parse without duplicate keys', () => {
  const examples = [...load('README.md').matchAll(/```yaml\r?\n([\s\S]*?)\r?\n```/g)];
  assert.ok(examples.length > 0, 'Missing YAML examples');
  for (const [,text] of examples) parseYaml(text);
});

test('v1 specification has typed defaults, dependencies and output refs', () => {
  assert.equal(v1.status, 'proposed-phase-0');
  const specs = Object.values(v1.workflows);
  for (const spec of specs) {
    const inputs = schemaInputs(spec);
    for (const input of Object.values(inputs)) {
      assert.ok(['string','number','boolean'].includes(input.type));
      assert.equal(typeof input.required, 'boolean');
      if (Object.hasOwn(input, 'default')) {
        assert.equal(input.required, false);
        checkLiteral(input.default, input);
      }
      if (input.from) {
        for (const stage of input.from.stages || [input.from.stage]) {
          assert.ok([...spec.requires, ...(spec.optionalRequires || [])].includes(stage), 'Source stage must be a dependency');
          if (input.from.output) assert.ok(specs.some(other => other.stage === stage &&
            other.outputs.includes(input.from.output)), 'Undeclared source output');
        }
      }
    }
    for (const stage of spec.requires) assert.ok(specs.some(other => other.stage === stage), 'Unknown stage');
  }
});
test('legacy, .NET, Python and Node fixtures parse and pass contracts', () => {
  validateCaller(fixture('legacy'), false);
  for (const name of ['dotnet','dotnet-signed','python','node']) validateCaller(fixture(name), true);
});
test('malformed and duplicate YAML keys fail', () => {
  assert.throws(() => parseYaml('jobs: [\n'));
  assert.throws(() => parseYaml('jobs: {}\njobs: {}\n'), /unique|duplicate/i);
});
test('unknown inputs rejected', () => reject(x => {x.jobs.quality.with.extra = true;}, /Unknown input/));
test('missing required inputs rejected', () => reject(x => {delete x.jobs.quality.with.source_commit;}, /Missing required/));
test('incorrect types rejected', () => reject(x => {x.jobs.quality.with.line_threshold = '80';}, /Incorrect input type/));
test('out-of-range thresholds rejected', () => reject(x => {x.jobs.quality.with.branch_threshold = 101;}, /Above maximum/));
test('invalid runner JSON rejected', () => reject(x => {x.jobs.quality.with.linux_runner = '{"labels":["self-hosted"]}';}, /Missing runner group/));
test('write privilege on quality rejected', () => reject(x => {x.jobs.quality.permissions.contents = 'write';}, /Incorrect least-privilege/));
test('unsafe script path rejected', () => reject(x => {x.jobs.package.with.package_script = '../secret.ps1';}, /Unsafe repository-relative/));
test('invalid deployment target rejected', () => reject(x => {x.jobs.deploy.with.targets = '["macos"]';}, /Unknown deployment target/, 'node'));
test('unversioned provider ref rejected', () => reject(x => {x.jobs.quality.uses = x.jobs.quality.uses.replace(v1.fixtureRef,'main');}, /commit pinned/));
test('YAML-only suppression required', () => reject(x => {delete x.on.push['paths-ignore'];}, /YAML-only suppression/));
test('write privilege on deploy rejected', () => reject(x => {x.jobs.deploy.permissions.contents = 'write';}, /Incorrect least-privilege/, 'node'));
test('synthetic success cannot replace needs result', () => reject(x => {x.jobs.publish.with.quality_result = 'success';}, /direct needs/));
test('wrong source output rejected', () => reject(x => {x.jobs.quality.with.source_commit = '${{ needs.identity.outputs.version }}';}, /Wrong output/));
test('literal commit cannot bypass identity', () => reject(x => {x.jobs.quality.with.source_commit = 'a'.repeat(40);}, /direct needs/));
test('missing quality dependency rejected', () => reject(x => {x.jobs.publish.needs = ['identity','package'];}, /Missing direct needs/));
test('deployment cannot bypass quality', () => reject(x => {x.jobs.deploy.needs = ['identity'];}, /Missing direct needs/, 'node'));
test('publication cannot bypass eligibility', () => reject(x => {x.jobs.publish.if = 'always()';}, /Missing release eligibility/));
test('wrong artifact output rejected', () => reject(x => {x.jobs.publish.with.artifact_id = '${{ needs.package.outputs.artifact_digest }}';}, /Wrong output/));
test('inherited secrets rejected', () => reject(x => {x.jobs.quality.secrets = 'inherit';}, /Unexpected caller job property/));
test('quality cannot be skipped with conditional', () => reject(x => {x.jobs.quality.if = 'false';}, /cannot be conditionally bypassed/));
test('arbitrary command expression rejected', () => reject(x => {x.jobs.package.with.package_script = '${{ github.event.pull_request.title }}';}, /Unexpected expression/));
test('required signing rejects missing credential', () => reject(x => {delete x.jobs.sign.secrets.signing_password;}, /Incomplete signing credentials/, 'dotnet-signed'));
test('signed publication cannot use unsigned package result', () => reject(x => {x.jobs.publish.with.artifact_id = '${{ needs.package.outputs.artifact_id }}';}, /Wrong publication producer/, 'dotnet-signed'));
test('candidate packaging cannot become release packaging', () => reject(x => {x.jobs.candidate.if = '${{ needs.identity.outputs.release_eligible == \'true\' }}';}, /Missing release eligibility/));
test('installer naming contract examples are canonical', () => {
  for (const {projectName, version, filename} of v1.installerNaming.examples) {
    assert.equal(installerFilename(projectName, version), filename);
    assert.equal(assertInstallerFilename(projectName, version, filename), filename);
  }
});
test('project name normalization removes punctuation and special characters, preserves words, and lowercases', () => {
  assert.equal(normalizeProjectName('  BI:FROST!\t VECTOR#  '), 'bifrost_vector');
  assert.equal(normalizeProjectName('A-B_C.D/E'), 'abcde');
  assert.equal(normalizeProjectName('ProjectHopeLynden'), 'projecthopelynden');
  assert.equal(normalizeProjectName('DCS \u00a9 10'), 'dcs_10');
});
test('invalid or empty normalized names fail closed', () => {
  for (const input of ['', '   ', '---!_#', null]) assert.throws(() => normalizeProjectName(input), /display name/);
});
test('installer names preserve exact numeric version components without normalizing or adding v', () => {
  assert.equal(installerFilename('Example', '1.1.0'), 'example_setup_1.1.0.exe');
  assert.equal(installerFilename('Example', '1.01.0.0'), 'example_setup_1.01.0.0.exe');
  for (const input of ['v1.1.0.0', '1.1', '1.1.0.0-beta', '1.1.0.0.0', '1.1.0/evil', '1.1.0\n', 1]) {
    assert.throws(() => installerFilename('Example', input), /validated/);
  }
});
test('noncanonical filename and oversized filename fail closed', () => {
  for (const input of ['setup.exe','BIFROST_VECTOR_setup_1.1.0.0.exe','bifrost_vector_setup_1.1.0.exe','../bifrost_vector_setup_1.1.0.0.exe']) {
    assert.throws(() => assertInstallerFilename('BIFROST VECTOR','1.1.0.0',input), /canonical filename/);
  }
  assert.throws(() => installerFilename('a'.repeat(256), '1.1.0.0'), /filename limit/);
});
test('candidate and release package require a valid display name', () => {
  reject(x => {delete x.jobs.candidate.with.project_name;}, /Missing required input/);
  reject(x => {x.jobs.package.with.project_name = '---';}, /empty shortname/);
});
test('additional artifacts cannot contain a hard-coded installer executable', () => {
  reject(x => {x.jobs.package.with.non_installer_paths = '["dist/setup.exe"]';}, /canonical name output/);
  reject(x => {x.jobs.publish.with.non_installer_assets = '["BIFROST-VECTOR-Setup.exe"]';}, /canonical name output/);
});
test('publication and signing must receive canonical installer-name output and correct project name', () => {
  reject(x => {x.jobs.publish.with.installer_name = 'setup.exe';}, /direct needs/);
  reject(x => {x.jobs.publish.with.project_name = 'Other';}, /Project display name must match/);
  reject(x => {x.jobs.sign.with.installer_name = 'setup.exe';}, /direct needs/, 'dotnet-signed');
  reject(x => {x.jobs.publish.with.installer_name = '${{ needs.package.outputs.installer_name }}';}, /Wrong publication producer/, 'dotnet-signed');
});
