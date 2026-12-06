export function readLogoInfo(bytes: Buffer): { width: number, height: number, still: boolean } {
  const format = bytes.toString('ascii', 0, 8)
  if (bytes.length < 18 || !/^bicycle[01]$/.test(format)) throw new Error('Supply a firmware .anim file for the logo')
  const width = bytes[9]
  const height = bytes[10]
  if (!width || !height || width > 16 || height > 16) throw new Error('The BUSY Bar logo must fit in 16x16 pixels')

  let still = false
  if (format === 'bicycle1' && bytes.length >= 34) {
    // Format v1 stores NUL-terminated section names after each section's frame range and offset
    const end = 34 + bytes.readUInt32LE(18)
    const sections = bytes.readUInt32LE(26)
    for (let index = 0, offset = 34; index < sections && offset + 12 < end && end <= bytes.length; index++) {
      const nameStart = offset + 12
      const nameEnd = bytes.indexOf(0, nameStart)
      if (nameEnd < 0 || nameEnd >= end) break
      const singleFrame = bytes.readUInt32LE(offset) === bytes.readUInt32LE(offset + 4)
      if (singleFrame && bytes.toString('utf8', nameStart, nameEnd) === 'idle') {
        still = true
        break
      }
      offset = nameEnd + 1
    }
  }
  return { width, height, still }
}
