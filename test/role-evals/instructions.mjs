// Reuse the plugin's generator without installing a local profile.
import { readFileSync } from 'node:fs';
import { parseRole, codexAgentToml } from '../../plugins/methodology/cli/lib/agents.mjs';
const name = process.argv[2];
if (!/^[a-z-]+$/.test(name)) throw new Error('invalid role');
const file = new URL('../../plugins/roles/agents/' + name + '.md', import.meta.url);
const profile = codexAgentToml(parseRole(readFileSync(file,'utf8')), {
  rolesVersion: '0.12.0', xhigh: true, readOnly: false,
});
process.stdout.write(JSON.parse(profile.match(/^developer_instructions = (.+)$/m)[1]));
