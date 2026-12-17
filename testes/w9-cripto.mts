// testes/w9-cripto.mts — o número do W-9 cifrado (lib/w9-cripto.ts)
//
// O SSN/EIN do prestador nunca fica em claro no banco: AES-256-GCM com a
// chave só na Vercel, amarrado ao cliente. Aqui: ida e volta, adulteração,
// cifrado levado a outro cliente, chave ausente ou mal formada, e a troca de
// chave sem regravar nada.

import { randomBytes } from 'node:crypto'
import { cifrarTin, decifrarTin, chavesDoW9, chaveDoW9Configurada, SemChaveDoW9, CHAVE_AUSENTE } from '../lib/w9-cripto.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: any) => c ? passou++ : (falhou++, console.log('FALHOU:', n))
const lanca = (fn: () => any): any => { try { fn(); return null } catch (e) { return e } }

const k1 = randomBytes(32).toString('base64'), k2 = randomBytes(32).toString('base64')
const env1 = { W9_CHAVE: k1 }
const env12 = { W9_CHAVE: k1, W9_CHAVE_V2: k2 }

const c = cifrarTin('041234567', 'cliente-A', env1)
eq('ida e volta', decifrarTin(c.cifrado, c.versao, 'cliente-A', env1), '041234567')
eq('versão 1 com a W9_CHAVE', c.versao, 1)
ok('o cifrado não contém o número', !Buffer.from(c.cifrado, 'base64').toString('latin1').includes('041234567') && !c.cifrado.includes('041234567'))
ok('o mesmo número cifra diferente a cada vez (IV novo)', cifrarTin('041234567', 'cliente-A', env1).cifrado !== c.cifrado)
ok('cifrado levado a OUTRO cliente não se decifra', lanca(() => decifrarTin(c.cifrado, 1, 'cliente-B', env1)) instanceof Error)

const b = Buffer.from(c.cifrado, 'base64')
const mexido = Buffer.from(b); mexido[b.length - 1] ^= 1
ok('cifrado adulterado não se decifra', lanca(() => decifrarTin(mexido.toString('base64'), 1, 'cliente-A', env1)) instanceof Error)
const tagMexida = Buffer.from(b); tagMexida[14] ^= 1
ok('tag adulterada não se decifra', lanca(() => decifrarTin(tagMexida.toString('base64'), 1, 'cliente-A', env1)) instanceof Error)
ok('cifrado curto demais', lanca(() => decifrarTin('QUJD', 1, 'cliente-A', env1)) instanceof Error)
ok('com outra chave não se decifra', lanca(() => decifrarTin(c.cifrado, 1, 'cliente-A', { W9_CHAVE: k2 })) instanceof Error)

const semChave = lanca(() => cifrarTin('041234567', 'cliente-A', {}))
ok('sem chave: recusa gravar (nunca em claro)', semChave instanceof SemChaveDoW9 && semChave.message === CHAVE_AUSENTE)
ok('sem chave: a mensagem diz como gerar e onde cadastrar', CHAVE_AUSENTE.includes('openssl rand -base64 32') && CHAVE_AUSENTE.includes('Vercel'))
const curta = lanca(() => cifrarTin('041234567', 'cliente-A', { W9_CHAVE: randomBytes(16).toString('base64') }))
ok('chave de 16 bytes: recusa, dizendo o tamanho', curta instanceof SemChaveDoW9 && /32 bytes/.test(curta.message) && /tem 16/.test(curta.message))
ok('chave que não é base64 de 32 bytes: recusa', lanca(() => chavesDoW9({ W9_CHAVE: 'minha-senha-secreta' })) instanceof SemChaveDoW9)
eq('configurada: sim, não, mal formada', [chaveDoW9Configurada(env1), chaveDoW9Configurada({}), chaveDoW9Configurada({ W9_CHAVE: 'x' })], [true, false, false])
ok('espaço e quebra de linha em volta da chave não atrapalham', decifrarTin(cifrarTin('1', 'X', { W9_CHAVE: ` ${k1}\n` }).cifrado, 1, 'X', env1) === '1')

// Troca de chave: o novo vai na maior; o antigo continua legível com a antiga.
const c2 = cifrarTin('987650001', 'cliente-A', env12)
eq('com V2 configurada, o número novo vai na versão 2', c2.versao, 2)
eq('o da versão 2 se lê', decifrarTin(c2.cifrado, 2, 'cliente-A', env12), '987650001')
eq('o antigo (versão 1) continua legível', decifrarTin(c.cifrado, 1, 'cliente-A', env12), '041234567')
const semV2 = lanca(() => decifrarTin(c2.cifrado, 2, 'cliente-A', env1))
ok('sem a chave da versão da linha: recusa dizendo a versão', semV2 instanceof SemChaveDoW9 && /versão 2/.test(semV2.message))
ok('a versão 1 não abre o que foi na 2', lanca(() => decifrarTin(c2.cifrado, 1, 'cliente-A', env12)) instanceof Error)
eq('versões lidas: 1 e 2', Array.from(chavesDoW9(env12).keys()), [1, 2])
eq('só a V3, sem a W9_CHAVE: versão 3', cifrarTin('1', 'X', { W9_CHAVE_V3: k2 }).versao, 3)

// Varredura: mil números, cada um volta igual e só no próprio cliente.
let erros = 0
for (let i = 0; i < 1000; i++) {
  const n = String(Math.floor(Math.random() * 1e9)).padStart(9, '0')
  const cli = `c${i % 7}`
  const x = cifrarTin(n, cli, env12)
  if (decifrarTin(x.cifrado, x.versao, cli, env12) !== n) erros++
  if (!(lanca(() => decifrarTin(x.cifrado, x.versao, `c${(i % 7) + 1}`, env12)) instanceof Error)) erros++
}
eq('varredura: mil números voltam iguais e só no próprio cliente', erros, 0)

console.log(`\n${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
