// First run: npm run setup. Creates config.yaml (username and a random password) and .env from the example, if they don't exist.
// Existing files are left untouched. The password is shown once — save it in a password manager.
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { CONFIG_FILE, ROOT } from '../server/config.ts'

const env = join(ROOT, '.env')
if (existsSync(env)) console.log('✓ .env already exists')
else {
  copyFileSync(join(ROOT, '.env.example'), env)
  console.log('✓ created .env from .env.example — for access from your phone, set PUBLIC_HOST there')
}

if (existsSync(CONFIG_FILE)) console.log(`✓ ${CONFIG_FILE} already exists`)
else {
  const username = (process.argv[2] ?? userInfo().username).replace(/[^\w.-]/g, '') || 'me'
  const password = randomBytes(18).toString('base64url')
  writeFileSync(
    CONFIG_FILE,
    `# Chat sign-in. Do not commit this to git.\nusername: ${username}\npassword: "${password}"\n# Emergency password sign-in in case you lose all passkeys:\n# allow_password: true\n`,
    { mode: 0o600 },
  )
  console.log(`✓ created ${CONFIG_FILE}`)
  console.log(`\n  Username: ${username}\n  Password: ${password}\n`)
  console.log('  Save the password. After the first sign-in, add a passkey (Face ID, Touch ID, YubiKey)')
  console.log('  in "Settings → Account → Sign-in and security" and disable password sign-in.')
}
console.log('\nNext: npm run build && npm run doctor && npm start')
