import fs from 'node:fs/promises'
import path from 'node:path'

export function sniffImageMediaType(bytes) {
  if (!(bytes instanceof Uint8Array)) return null
  if (
    bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (bytes.length >= 6) {
    const head = Buffer.from(bytes.subarray(0, 6)).toString('ascii')
    if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
  }
  if (bytes.length >= 12) {
    const riff = Buffer.from(bytes.subarray(0, 4)).toString('ascii')
    const webp = Buffer.from(bytes.subarray(8, 12)).toString('ascii')
    if (riff === 'RIFF' && webp === 'WEBP') return 'image/webp'
  }
  return null
}

function insideRoot(candidate, root) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

async function resolveAllowedRoots(allowedImageDirs, cwd) {
  const roots = []
  for (const raw of allowedImageDirs) {
    const absolute = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw)
    try {
      const real = await fs.realpath(absolute)
      const stat = await fs.stat(real)
      if (stat.isDirectory()) roots.push(real)
    } catch {
      // Missing configured roots are ignored; if none remain, loading fails closed.
    }
  }
  return [...new Set(roots)]
}

function failure(reason, message) {
  return { ok: false, reason, message }
}

export async function loadImages(imagePaths, config, cwd) {
  if (!Array.isArray(imagePaths) || imagePaths.length === 0) {
    return failure('no_images', '至少提供一张截图路径')
  }
  if (imagePaths.length > config.maxImages) {
    return failure('too_many_images', `最多允许 ${config.maxImages} 张截图`)
  }
  if (config.allowedImageDirs.length === 0) {
    return failure('allowed_dirs_not_configured', '尚未配置 allowedImageDirs，拒绝读取任何图片')
  }
  const roots = await resolveAllowedRoots(config.allowedImageDirs, cwd)
  if (roots.length === 0) {
    return failure('allowed_dirs_missing', '配置的 allowedImageDirs 均不存在或不是目录')
  }

  const images = []
  const seen = new Set()
  let totalBytes = 0
  for (const rawPath of imagePaths) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '' || rawPath.length > 4096 || rawPath.includes('\0')) {
      return failure('invalid_image_path', '截图路径必须是 1..4096 字符的普通路径')
    }
    const requested = path.isAbsolute(rawPath)
      ? rawPath
      : path.resolve(cwd, rawPath)
    let realPath
    try {
      realPath = await fs.realpath(requested)
    } catch {
      return failure('image_not_found', `找不到截图：${path.basename(rawPath)}`)
    }
    if (!roots.some(root => insideRoot(realPath, root))) {
      return failure('image_outside_allowed_dirs', `截图不在允许目录内：${path.basename(rawPath)}`)
    }
    if (seen.has(realPath)) {
      return failure('duplicate_image', `截图重复：${path.basename(realPath)}`)
    }
    seen.add(realPath)
    const stat = await fs.stat(realPath)
    if (!stat.isFile()) {
      return failure('image_not_file', `不是普通文件：${path.basename(realPath)}`)
    }
    if (stat.size > config.maxImageBytes) {
      return failure('image_too_large', `单张截图超过 ${config.maxImageBytes} 字节`)
    }
    totalBytes += stat.size
    if (totalBytes > config.maxTotalImageBytes) {
      return failure('total_images_too_large', `截图总大小超过 ${config.maxTotalImageBytes} 字节`)
    }
    const bytes = await fs.readFile(realPath)
    if (bytes.length > config.maxImageBytes) {
      return failure('image_too_large', `单张截图超过 ${config.maxImageBytes} 字节`)
    }
    const mediaType = sniffImageMediaType(bytes)
    if (mediaType === null) {
      return failure('unsupported_image_type', `不支持的截图格式：${path.basename(realPath)}（仅 PNG/JPEG/WebP/GIF）`)
    }
    images.push({
      path: realPath,
      name: path.basename(realPath),
      bytes,
      mediaType,
      size: bytes.length,
    })
  }
  return { ok: true, images }
}
