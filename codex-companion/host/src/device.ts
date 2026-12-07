import { lstat, readFile } from 'node:fs/promises'
import { validateHeaderValue } from 'node:http'

export const defaultDevice = 'http://10.0.4.20'

export function barHeaders(token?: string): Record<string, string> {
  return token ? { 'X-API-Token': token } : {}
}

export async function deviceOptions(address = defaultDevice, tokenFile?: string) {
  const url = new URL(address)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an HTTP(S) device URL without credentials')
  if (!tokenFile) return { url }
  const file = await lstat(tokenFile)
  if (!file.isFile() || (process.getuid && (file.uid !== process.getuid() || Boolean(file.mode & 0o077)))) {
    throw new Error('The BUSY Bar token file must be a private regular file owned by you')
  }
  const token = (await readFile(tokenFile, 'utf8')).replace(/\r?\n$/, '')
  if (!token.trim()) throw new Error('The BUSY Bar token file is empty')
  try { validateHeaderValue('X-API-Token', token) } catch { throw new Error('The BUSY Bar token must fit on one HTTP header line') }
  return { url, token }
}
