import fs from 'node:fs/promises';
import path from 'node:path';

export async function verificationTarget(project, argument = 'installed-2.0.json') {
  let kind = 'source';
  let directory = project;
  let receipt;
  if (argument !== '--source') {
    const match = /^(installed|extracted)-\d+(?:\.\d+){1,3}\.json$/.exec(argument);
    if (!match) throw new Error('Expected an installed or extracted release receipt');
    kind = match[1];
    receipt = JSON.parse(await fs.readFile(path.join(project, 'evidence', argument), 'utf8'));
    directory = path.dirname(kind === 'extracted' ? receipt.Executable : receipt.InstalledExecutable);
  }
  const appRoot = kind === 'source' ? project : path.join(directory, 'resources', 'app.asar');
  const {version} = JSON.parse(await fs.readFile(path.join(appRoot, 'package.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(version) || (receipt && receipt.ProductVersion !== version)) {
    throw new Error('Application version does not match the receipt');
  }
  const resources = kind === 'source' ? path.join(project, 'resources') : path.join(directory, 'resources', 'core');
  return {kind, directory, appRoot, resources, version, receipt};
}
