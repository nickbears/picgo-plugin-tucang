/**
 * picgo-plugin-tucang - PicGo 图仓(tucang.cc)上传插件
 *
 * 作者：小奶鲨
 * GitHub：https://github.com/nickbears
 * 微信：nickbears
 * License：MIT
 */

'use strict'

const fs = require('fs')
const FormData = require('form-data')

const API_UPLOAD = 'https://api.tucang.cc/api/v1/upload'
const API_DELETE = 'https://api.tucang.cc/api/v1/deleteImage'

/**
 * 解析"文件夹映射"文本：每行一个 "名称=ID"，或直接写一个纯 ID。
 * 例如：
 *   博客图片=123
 *   生活相册=456
 *   789        ← 纯 ID 行，下拉显示名与 ID 相同
 */
function parseFolders(text) {
  if (!text) return []
  const list = []
  for (const line of String(text).split(/\r?\n/)) {
    const t = line.trim()
    if (!t) continue
    const idx = t.lastIndexOf('=')
    if (idx > 0 && idx < t.length - 1) {
      const name = t.slice(0, idx).trim()
      const value = t.slice(idx + 1).trim()
      if (name && value) list.push({ name, value })
    } else {
      // 纯 ID 行：整行即文件夹 ID，下拉显示名与 ID 相同
      list.push({ name: t, value: t })
    }
  }
  return list
}

/**
 * 从 PicGo 输入项中取出图片 Buffer。
 * PicGo 2.x 的输入项为 { buffer, fileName, ... }，
 * path transformer 下为 { path, fileName, ... }，这里做兼容。
 */
function getBuffer(file) {
  if (!file) throw new Error('上传项为空')
  if (file.buffer) return file.buffer
  const p = file.path || file.filePath || (typeof file === 'string' ? file : '')
  if (p) return fs.readFileSync(p)
  const keys = typeof file === 'object' ? Object.keys(file).join(',') : typeof file
  throw new Error(`无法读取图片文件（缺少 buffer/path），字段：${keys}`)
}

function getFileName(file) {
  return file.fileName || file.name || file.path || 'image.png'
}

/**
 * 把 PicGo 的 Request 响应统一成对象。
 * 兼容 axios 风格（resp.data 为响应体）与 JSON 字符串响应体。
 */
function normalizeBody(resp) {
  let body = resp && resp.data !== undefined ? resp.data : resp
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch (e) {
      // 解析失败则按原字符串处理
    }
  }
  return body
}

/**
 * 上传单张图片到图仓。
 * 接口：POST https://api.tucang.cc/api/v1/upload（multipart/form-data）
 * 成功返回：{ code:"200", msg:"请求成功", data:{ url, md5 }, success:true }
 */
async function uploadOne(ctx, file, token, folderId) {
  const form = new FormData()
  form.append('token', token)
  form.append('file', getBuffer(file), getFileName(file))
  if (folderId) form.append('folderId', String(folderId))

  const resp = await ctx.Request.request({
    method: 'POST',
    url: API_UPLOAD,
    headers: form.getHeaders(),
    body: form,
  })

  const body = normalizeBody(resp)

  if (body && String(body.code) === '200' && body.data && body.data.url) {
    return {
      fileName: getFileName(file),
      imgUrl: body.data.url,
      md5: body.data.md5,
    }
  }

  const msg = (body && body.msg) || JSON.stringify(body)
  throw new Error(`图仓上传失败：${msg}`)
}

/**
 * 从相册记录里取 md5。
 * 优先用上传时写入的 md5；老记录没有 md5 时从图片直链里解析
 * （图仓直链形如 https://img.tucang.cc/api/image/show/<md5>，也兼容 URL 中带 32 位 md5 的情况）。
 */
function pickMd5(file) {
  if (!file) return ''
  if (file.md5) return String(file.md5).trim()
  const url = String(file.imgUrl || file.url || '')
  const hex = url.match(/([a-fA-F0-9]{32})/)
  if (hex) return hex[1].toLowerCase()
  const show = url.match(/\/image\/show\/([^/?#]+)/i)
  if (show) return show[1]
  return ''
}

/**
 * 批量删除图仓图片。
 * 接口：POST https://api.tucang.cc/api/v1/deleteImage（application/json）
 * 参数：{ token, md5s: string[] }
 */
async function deleteImages(ctx, md5s, token) {
  const resp = await ctx.Request.request({
    method: 'POST',
    url: API_DELETE,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, md5s }),
  })
  return normalizeBody(resp)
}

function notify(ctx, title, body) {
  try {
    ctx.emit('notification', { title, body })
  } catch (e) {
    // 部分环境（picgo-core CLI）没有 notification，忽略即可
  }
}

/**
 * 处理 PicGo 相册删除事件：只处理图床类型为 tucang 的图片，
 * 其余图床的记录原样跳过，避免误删。
 */
async function handleRemove(ctx, files) {
  const config = ctx.getConfig('picBed.tucang') || {}
  // 用户关掉开关时，相册删除只影响本地，不动云端
  if (config.removeRemote === false) return

  const list = (Array.isArray(files) ? files : [files]).filter(
    (f) => f && (f.type === 'tucang' || (!f.type && /tucang\.cc/i.test(String(f.imgUrl || ''))))
  )
  if (!list.length) return

  if (!config.token) {
    notify(ctx, '图仓', '未配置 Token，已跳过云端删除')
    return
  }

  const md5s = Array.from(new Set(list.map(pickMd5).filter(Boolean)))
  if (!md5s.length) {
    notify(ctx, '图仓', '未能识别图片 md5，已跳过云端删除')
    return
  }

  const body = await deleteImages(ctx, md5s, config.token)
  const code = body && String(body.code)
  if (code === '200') {
    notify(ctx, '图仓', `已从图仓删除 ${md5s.length} 张图片`)
  } else {
    const msg = (body && body.msg) || JSON.stringify(body)
    notify(ctx, '图仓', `云端删除失败：${msg}`)
  }
}

module.exports = (ctx) => {
  const register = () => {
    // PicGo 3.x：helper.uploader.register(id, { name, handle, config })
    // （2.x 的单参数写法 register(uploaderObj) 在 3.x 会因缺 handle 抛错，导致插件被移除）
    ctx.helper.uploader.register('tucang', {
      get name() {
        return '图仓'
      },
      config: () => [
        {
          name: 'token',
          type: 'password',
          alias: 'Token',
          default: '',
          required: true,
          message: '图仓 Token（图仓官网登录后：我的 → 设置 → Token）',
        },
        {
          name: 'folderMap',
          type: 'editor',
          alias: '文件夹映射',
          default: '',
          required: false,
          message: '每行一个：文件夹名=文件夹ID，或直接写文件夹ID',
          tips: '每行一个"名称=ID"，或直接写文件夹ID，例如：\n博客图片=123\n456\n\n- 文件夹ID 可在图仓【图片管理】中查看\n- 修改名称即可重命名下拉选项\n- 留空则上传到根目录',
        },
        {
          name: 'folder',
          type: 'list',
          alias: '上传文件夹',
          dependsOn: ['folderMap'],
          choices: (answers) => parseFolders(answers.folderMap),
          default: (answers) => {
            const list = parseFolders(answers.folderMap)
            return list.length ? list[0].value : ''
          },
          required: false,
          message: '选择要上传到的文件夹（留空上传根目录）',
        },
        {
          name: 'removeRemote',
          type: 'confirm',
          alias: '相册删除时同步删除图仓',
          default: true,
          required: false,
          message: '在 PicGo 相册里删除图片时，是否同时删除图仓云端原图',
        },
      ],
      async handle(ctx) {
        const config = ctx.getConfig('picBed.tucang')
        if (!config || !config.token) {
          throw new Error('请先在图仓插件设置中填写 Token')
        }
        // 优先使用下拉选择的 folder；兼容旧版本的 folderId 输入
        const folderId = (config.folder || config.folderId || '').toString()

        // PicGo 3.x：transformer 已把待上传项写进 ctx.output。
        // 这时要就地给每一项补 imgUrl，不能再 push 新项 ——
        // 否则缺 imgUrl 的原始项会被 PicGo 记成失败，弹窗变成“部分文件上传失败”。
        if (Array.isArray(ctx.output) && ctx.output.length) {
          for (const file of ctx.output) {
            const ret = await uploadOne(ctx, file, config.token, folderId)
            file.imgUrl = ret.imgUrl
            if (ret.md5) file.md5 = ret.md5
          }
          return
        }

        // PicGo 2.x / CLI：output 由上传器自行填充
        for (const file of ctx.input || []) {
          ctx.output.push(await uploadOne(ctx, file, config.token, folderId))
        }
      },
    })

    // 相册里删除图片时同步删除图仓上的原图
    if (typeof ctx.on === 'function') {
      ctx.on('remove', (files) => {
        handleRemove(ctx, files).catch((err) => {
          notify(ctx, '图仓', `云端删除失败：${err && err.message ? err.message : err}`)
        })
      })
    }
  }
  return { register }
}

// 供测试使用
module.exports.parseFolders = parseFolders
module.exports.pickMd5 = pickMd5
module.exports.deleteImages = deleteImages
module.exports.handleRemove = handleRemove
