// Uso: node build-bundle.mjs <repo-git> <ref> <arquivo-senha>
// Empacota os arquivos versionados de <ref> em bundle.enc, cifrado com a senha.
// Renomeia o prefixo trust- para tf- (pastas, name: dos SKILL.md e referências).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { encrypt } from './crypto.mjs';

const [repo, ref, senhaFile] = process.argv.slice(2);
const senha = fs.readFileSync(senhaFile, 'utf8').trim();
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { maxBuffer: 1 << 28 });

const renomear = (s) => s.replace(/\btrust-/g, 'tf-');

const files = {};
for (const f of git('ls-tree', '-r', '-z', '--name-only', ref).toString().split('\0').filter(Boolean)) {
  const buf = git('show', `${ref}:${f}`);
  const texto = !buf.includes(0);
  files[renomear(f)] = (texto ? Buffer.from(renomear(buf.toString('utf8'))) : buf).toString('base64');
}
// Migração: quem instalou pelo instalador original tem links trust-X que o
// instalador renomeado não enxerga (ele só conhece tf-X). Antes de ler o estado,
// renomeia cada trust-X gerenciado (link em ~/.claude/skills apontando para a
// cópia em ~/.agents/skills) para tf-X, que aí aparece como instalado e é
// atualizado — ou removido, se desmarcado. Entradas alheias não são tocadas.
const MIGRACAO = `
import fs from 'node:fs';
export function migrarPrefixoTrust(skills, { agentsDir, claudeDir }) {
  for (const { name } of skills) {
    if (!name.startsWith('tf-')) continue;
    const antigo = 'trust-' + name.slice(3);
    const linkAntigo = path.join(claudeDir, antigo);
    const copiaAntiga = path.join(agentsDir, antigo);
    try {
      if (!fs.lstatSync(linkAntigo).isSymbolicLink()) continue;
      if (path.resolve(claudeDir, fs.readlinkSync(linkAntigo)) !== copiaAntiga) continue;
    } catch { continue; }
    const linkNovo = path.join(claudeDir, name);
    const copiaNova = path.join(agentsDir, name);
    fs.rmSync(linkAntigo, { recursive: true, force: true });
    let novoExiste = true;
    try { fs.lstatSync(linkNovo); } catch { novoExiste = false; }
    if (novoExiste || fs.existsSync(copiaNova)) {
      fs.rmSync(copiaAntiga, { recursive: true, force: true });
    } else {
      fs.renameSync(copiaAntiga, copiaNova);
      fs.symlinkSync(copiaNova, linkNovo, 'junction');
    }
  }
}
`;
const migracaoPath = 'installer/migrar-prefixo.mjs';
files[migracaoPath] = Buffer.from(`import path from 'node:path';\n${MIGRACAO}`).toString('base64');

const cliPath = 'installer/cli.mjs';
let cli = Buffer.from(files[cliPath], 'base64').toString('utf8');
const ancoraImport = /^import \{[^}]*\} from '\.\/core\.mjs';$/m;
const ancoraSkills = 'const skills = discoverSkills(repoRoot).map(';
if (!ancoraImport.test(cli) || !cli.includes(ancoraSkills)) {
  throw new Error('installer/cli.mjs mudou: âncoras da migração trust- → tf- não encontradas');
}
cli = cli
  .replace(ancoraImport, (m) => `${m}\nimport { migrarPrefixoTrust } from './migrar-prefixo.mjs';`)
  .replace(ancoraSkills, `migrarPrefixoTrust(discoverSkills(repoRoot), dirs);\n${ancoraSkills}`);
files[cliPath] = Buffer.from(cli).toString('base64');

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bundle.enc');
fs.writeFileSync(out, encrypt(zlib.gzipSync(JSON.stringify(files)), senha));
console.log(`bundle.enc: ${Object.keys(files).length} arquivos`);
