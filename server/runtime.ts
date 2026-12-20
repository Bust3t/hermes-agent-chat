// Our own Python scripts inside Hermes own environment (its venv, PYTHONPATH, HERMES_HOME): the launch command comes from
// the stock `hermes --print-runtime-command`; we only substitute our script for its CLI.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { HERMES_AGENT_DIR, HERMES_HOME } from './config.ts'

const LAUNCHER = join(HERMES_AGENT_DIR, '.hermes', 'bin', 'hermes')

let base: Promise<string[]> | null = null

function runtimeCommand(): Promise<string[]> {
  base ??= (async () => {
    if (!existsSync(LAUNCHER)) throw new Error('no Hermes launcher')
    const { stdout } = await promisify(execFile)(LAUNCHER, ['--print-runtime-command'], { timeout: 20_000, env: { ...process.env, HERMES_HOME } })
    const cmd = JSON.parse(stdout) as string[]
    if (!/runpy\.run_module\([^)]*\)/.test(cmd.at(-1) ?? '')) throw new Error('unexpected Hermes launch command')
    return cmd
  })().catch((err: unknown) => {
    base = null
    throw err
  })
  return base
}

/** The command that runs script in the Hermes environment. */
export async function hermesScript(script: string): Promise<string[]> {
  const cmd = await runtimeCommand()
  const code = cmd.at(-1)!.replace(/runpy\.run_module\([^)]*\)/, `runpy.run_path(${JSON.stringify(script)}, run_name='__main__')`)
  return [...cmd.slice(0, -1), code]
}

export const hermesEnv = () => ({ ...process.env, HERMES_HOME })
