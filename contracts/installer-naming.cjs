'use strict';

// Normative pure naming contract for the future provider packaging adapter.
// No I/O, process execution, GitHub credentials, or workflow side effects.
function normalizeProjectName(projectName) {
  if (typeof projectName !== 'string') throw new TypeError('Project display name must be a string');
  const shortname = projectName.replace(/[^A-Za-z0-9\s]/g, '').trim().replace(/\s+/g, '_').toLowerCase();
  if (!shortname) throw new RangeError('Project display name normalizes to an empty shortname');
  return shortname;
}

function installerFilename(projectName, version) {
  // Tag/version validation is owned by the release identity stage. The
  // packaging stage receives the already validated, unprefixed version.
  if (typeof version !== 'string' || version.trim() !== version || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) {
    throw new RangeError('Expected a validated three- or four-component numeric version without v');
  }
  const filename = normalizeProjectName(projectName) + '_setup_' + version + '.exe';
  if (filename.length > 255) throw new RangeError('Installer filename exceeds Windows filename limit');
  return filename;
}

function assertInstallerFilename(projectName, version, filename) {
  const expected = installerFilename(projectName, version);
  if (filename !== expected) throw new RangeError('Installer filename does not match canonical filename: ' + expected);
  return expected;
}

module.exports = {normalizeProjectName, installerFilename, assertInstallerFilename};
