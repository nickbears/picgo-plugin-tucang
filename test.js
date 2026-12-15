'use strict'

// 本地 mock 测试：不依赖真实图仓 Token，验证插件注册、联动配置、上传与删除流程逻辑。
const plugin = require('./src/index.js')

function makeCtx({ token, folderMap, folder, simulateResponse }) {
  const holder = { registered: null }
  const ctx = {
    helper: {
      uploader: {
        register(id, u) {
          holder.registered = { ...u, name: id }
        },
      },
    },
    getConfig: () => (token === undefined ? null : { token, folderMap, folder }),
    input: [{ buffer: Buffer.from('fake-image-bytes'), fileName: 'test.png' }],
    output: [],
    Request: {
      request: async (opt) => {
        // 读取 form-data 内容，检查字段
        let bodyStr = ''
        if (opt.body && typeof opt.body.getBuffer === 'function') {
          bodyStr = opt.body.getBuffer().toString()
        } else if (opt.body && typeof opt.body[Symbol.asyncIterator] === 'function') {
          const chunks = []
          for await (const c of opt.body) chunks.push(c)
          bodyStr = Buffer.concat(chunks).toString()
        }
        console.log('  [mock] POST', opt.url)
        console.log('  [mock] form contains token:', bodyStr.includes('name="token"'))
        console.log('  [mock] form contains folderId:', bodyStr.includes('name="folderId"'))
        if (simulateResponse === 'success') {
          return { data: { code: '200', msg: '请求成功', data: { url: 'https://img.tucang.cc/api/image/show/abc123', md5: 'abc123' }, success: true } }
        }
        return { data: { code: '1001', msg: '请登录', data: null, success: false } }
      },
    },
  }
  return { holder, ctx }
}

async function runHandle(holder, ctx) {
  await holder.registered.handle.call(holder.registered, ctx)
}

async function main() {
  // 0. parseFolders 单元验证
  console.log('== 单元：parseFolders ==')
  const parsed = plugin.parseFolders('博客图片=123\n生活相册=456\n\n4274\n空行下一行')
  console.log('  parsed:', JSON.stringify(parsed))
  const m1 = parsed.find((x) => x.name === '博客图片' && x.value === '123')
  const m2 = parsed.find((x) => x.name === '生活相册' && x.value === '456')
  const m3 = parsed.find((x) => x.name === '4274' && x.value === '4274')
  if (parsed.length === 4 && m1 && m2 && m3 && parsed[3].value === '空行下一行') {
    console.log('  PASS: 解析正确（名称=ID 与纯 ID 行均接收，空行过滤）')
  } else {
    console.log('  FAIL: 解析结果不符')
    process.exitCode = 1
  }

  // 1. 联动配置字段验证
  console.log('== 单元：联动配置字段 ==')
  const dummy = makeCtx({ token: 't', simulateResponse: 'success' })
  const mod = plugin(dummy.ctx)
  mod.register()
  const fields = dummy.holder.registered.config()
  const folderField = fields.find((f) => f.name === 'folder')
  const mapField = fields.find((f) => f.name === 'folderMap')
  console.log('  folder type:', folderField && folderField.type, '| dependsOn:', JSON.stringify(folderField && folderField.dependsOn))
  const choices = folderField.choices({ folderMap: '博客图片=123\n生活相册=456' })
  console.log('  choices:', JSON.stringify(choices))
  const def = folderField.default({ folderMap: '博客图片=123\n生活相册=456' })
  console.log('  default:', JSON.stringify(def))
  const emptyChoices = folderField.choices({})
  console.log('  empty choices:', JSON.stringify(emptyChoices))
  if (folderField.type === 'list' && choices.length === 2 && choices[0].name === '博客图片' && choices[0].value === '123' && def === '123' && emptyChoices.length === 0 && mapField.type === 'editor') {
    console.log('  PASS: 下拉联动正确（选项来自映射、默认选第一个、空映射为空）')
  } else {
    console.log('  FAIL: 联动配置不符')
    process.exitCode = 1
  }

  // 2. 上传到指定文件夹（folder 下拉选中 456）
  console.log('== 场景2：选择文件夹 生活相册(456) 上传 ==')
  const b = makeCtx({ token: 'fake-token', folderMap: '博客图片=123\n生活相册=456', folder: '456', simulateResponse: 'success' })
  const modB = plugin(b.ctx)
  modB.register()
  await runHandle(b.holder, b.ctx)
  console.log('  output:', JSON.stringify(b.ctx.output))
  if (b.ctx.output.length === 1 && b.ctx.output[0].imgUrl === 'https://img.tucang.cc/api/image/show/abc123') {
    console.log('  PASS: 上传成功且输出 imgUrl 正确')
  } else {
    console.log('  FAIL: 输出不符')
    process.exitCode = 1
  }

  // 3. 未选文件夹（folder 为空）→ 不传 folderId
  console.log('== 场景3：未选择文件夹，上传根目录 ==')
  const c = makeCtx({ token: 'fake-token', folderMap: '', folder: '', simulateResponse: 'success' })
  const modC = plugin(c.ctx)
  modC.register()
  await runHandle(c.holder, c.ctx)
  if (c.ctx.output.length === 1) {
    console.log('  PASS: 根目录上传成功')
  } else {
    console.log('  FAIL: 输出不符')
    process.exitCode = 1
  }

  // 4. 接口失败
  console.log('== 场景4：接口返回失败 ==')
  const d = makeCtx({ token: 'fake-token', folderMap: 'a=1', folder: '1', simulateResponse: 'fail' })
  const modD = plugin(d.ctx)
  modD.register()
  try {
    await runHandle(d.holder, d.ctx)
    console.log('  FAIL: 应当抛出错误')
    process.exitCode = 1
  } catch (e) {
    console.log('  PASS: 正确抛出 ->', e.message)
  }

  // 5. 未配置 token
  console.log('== 场景5：未配置 token ==')
  const e = makeCtx({ token: undefined, simulateResponse: 'success' })
  const modE = plugin(e.ctx)
  modE.register()
  try {
    await runHandle(e.holder, e.ctx)
    console.log('  FAIL: 应当抛出错误')
    process.exitCode = 1
  } catch (err) {
    console.log('  PASS: 正确抛出 ->', err.message)
  }

  // 6. pickMd5 单元验证
  console.log('== 单元：pickMd5 ==')
  const md5FromField = plugin.pickMd5({ md5: 'ABC123', imgUrl: 'https://img.tucang.cc/x.png' })
  const md5FromShow = plugin.pickMd5({ imgUrl: 'https://img.tucang.cc/api/image/show/d41d8cd98f00b204e9800998ecf8427e' })
  const md5FromHex = plugin.pickMd5({ imgUrl: 'https://img.tucang.cc/d41d8cd98f00b204e9800998ecf8427e.jpg' })
  const md5None = plugin.pickMd5({ imgUrl: 'https://img.tucang.cc/tucang.jpg' })
  console.log('  field:', md5FromField, '| show:', md5FromShow, '| hex:', md5FromHex, '| none:', JSON.stringify(md5None))
  if (md5FromField === 'ABC123' && md5FromShow === 'd41d8cd98f00b204e9800998ecf8427e' && md5FromHex === 'd41d8cd98f00b204e9800998ecf8427e' && md5None === '') {
    console.log('  PASS: md5 解析正确（字段 > 直链，无 md5 返回空）')
  } else {
    console.log('  FAIL: md5 解析不符')
    process.exitCode = 1
  }

  // 7. 相册删除事件 → 调用 deleteImage 接口
  console.log('== 场景7：相册删除同步删除图仓原图 ==')
  function makeRemoveCtx({ token, deleteResp, removeRemote }) {
    const seen = { remove: null, notifications: [], deleteBody: null, deleteUrl: null }
    const ctx = {
      helper: { uploader: { register() {} } },
      getConfig: () => (token === undefined ? null : { token, removeRemote }),
      Request: {
        request: async (opt) => {
          if (String(opt.url).includes('deleteImage')) {
            seen.deleteUrl = opt.url
            seen.deleteBody = JSON.parse(opt.body)
            const body = deleteResp
            return typeof body === 'string' ? body : { data: body }
          }
          return { data: {} }
        },
      },
      on(event, cb) {
        if (event === 'remove') seen.remove = cb
      },
      emit(event, payload) {
        if (event === 'notification') seen.notifications.push(payload)
      },
    }
    return { ctx, seen }
  }

  const rm = makeRemoveCtx({ token: 'fake-token', deleteResp: { code: '200', msg: '删除成功', success: true } })
  plugin(rm.ctx).register()
  const files = [
    { fileName: 'a.png', type: 'tucang', md5: 'aaa111', imgUrl: 'https://img.tucang.cc/api/image/show/aaa111' },
    { fileName: 'b.png', type: 'tucang', imgUrl: 'https://img.tucang.cc/api/image/show/b52d6e7c8f90a1b2c3d4e5f60718293a' },
    { fileName: 'c.png', type: 'github', imgUrl: 'https://raw.githubusercontent.com/x/y.png' },
    { fileName: 'd.png', type: 'github', imgUrl: 'https://img.tucang.cc/api/image/show/keepme' },
  ]
  if (!rm.seen.remove) {
    console.log('  FAIL: 未注册 remove 事件')
    process.exitCode = 1
  } else {
    rm.seen.remove(files)
    await new Promise((r) => setTimeout(r, 20))
    const md5s = (rm.seen.deleteBody && rm.seen.deleteBody.md5s) || []
    console.log('  delete url:', rm.seen.deleteUrl)
    console.log('  delete body:', JSON.stringify(rm.seen.deleteBody))
    console.log('  notifications:', JSON.stringify(rm.seen.notifications))
    const ok =
      rm.seen.deleteBody &&
      rm.seen.deleteBody.token === 'fake-token' &&
      md5s.length === 2 &&
      md5s.includes('aaa111') &&
      md5s.includes('b52d6e7c8f90a1b2c3d4e5f60718293a') &&
      !md5s.includes('keepme') &&
      rm.seen.notifications[0] &&
      rm.seen.notifications[0].body.includes('2')
    if (ok) {
      console.log('  PASS: 只删 tucang 记录，md5 汇总正确，成功提示正常')
    } else {
      console.log('  FAIL: 删除请求或筛选不符')
      process.exitCode = 1
    }
  }

  // 8. 删除接口返回失败 → 提示失败，不抛未捕获异常
  console.log('== 场景8：删除接口失败 ==')
  const rm2 = makeRemoveCtx({ token: 'fake-token', deleteResp: { code: '400', msg: 'Token错误', success: false } })
  plugin(rm2.ctx).register()
  rm2.seen.remove([{ type: 'tucang', md5: 'abc', imgUrl: 'https://img.tucang.cc/x.png' }])
  await new Promise((r) => setTimeout(r, 20))
  console.log('  notifications:', JSON.stringify(rm2.seen.notifications))
  if (rm2.seen.notifications[0] && rm2.seen.notifications[0].body.includes('Token错误')) {
    console.log('  PASS: 失败提示带后端 msg')
  } else {
    console.log('  FAIL: 失败提示不符')
    process.exitCode = 1
  }

  // 9. 删除时未配置 token → 不发请求，仅提示
  console.log('== 场景9：删除时未配置 token ==')
  const rm3 = makeRemoveCtx({ token: undefined, deleteResp: { code: '200' } })
  plugin(rm3.ctx).register()
  rm3.seen.remove([{ type: 'tucang', md5: 'abc' }])
  await new Promise((r) => setTimeout(r, 20))
  console.log('  delete url:', rm3.seen.deleteUrl, '| notifications:', JSON.stringify(rm3.seen.notifications))
  if (!rm3.seen.deleteUrl && rm3.seen.notifications[0] && rm3.seen.notifications[0].body.includes('Token')) {
    console.log('  PASS: 未配置 token 时不请求，提示正确')
  } else {
    console.log('  FAIL: 未配置 token 处理不符')
    process.exitCode = 1
  }

  // 10. 配置项「相册删除时同步删除图仓」= 关闭 → 不发请求、不提示
  console.log('== 场景10：关闭同步删除开关 ==')
  const rm4 = makeRemoveCtx({ token: 'fake-token', removeRemote: false, deleteResp: { code: '200' } })
  plugin(rm4.ctx).register()
  rm4.seen.remove([{ type: 'tucang', md5: 'abc', imgUrl: 'https://img.tucang.cc/x.png' }])
  await new Promise((r) => setTimeout(r, 20))
  console.log('  delete url:', rm4.seen.deleteUrl, '| notifications:', JSON.stringify(rm4.seen.notifications))
  if (!rm4.seen.deleteUrl && rm4.seen.notifications.length === 0) {
    console.log('  PASS: 关闭开关后不请求云端、不弹提示')
  } else {
    console.log('  FAIL: 关闭开关后仍有云端操作')
    process.exitCode = 1
  }

  // 11. 配置项缺省（老配置没这个字段）→ 默认开启
  console.log('== 场景11：配置缺省时默认开启 ==')
  const rm5 = makeRemoveCtx({ token: 'fake-token', deleteResp: { code: '200' } })
  plugin(rm5.ctx).register()
  rm5.seen.remove([{ type: 'tucang', md5: 'abc' }])
  await new Promise((r) => setTimeout(r, 20))
  console.log('  delete url:', rm5.seen.deleteUrl, '| notifications:', JSON.stringify(rm5.seen.notifications))
  if (rm5.seen.deleteUrl && rm5.seen.notifications[0] && rm5.seen.notifications[0].body.includes('1')) {
    console.log('  PASS: 缺省按开启处理')
  } else {
    console.log('  FAIL: 缺省行为不符')
    process.exitCode = 1
  }

  // 12. 配置表单包含 removeRemote 开关，默认开启
  console.log('== 单元：removeRemote 配置字段 ==')
  const cfgCtx = makeCtx({ token: 't', simulateResponse: 'success' })
  plugin(cfgCtx.ctx).register()
  const cfgFields = cfgCtx.holder.registered.config()
  const sw = cfgFields.find((f) => f.name === 'removeRemote')
  console.log('  removeRemote:', JSON.stringify(sw))
  if (sw && sw.type === 'confirm' && sw.default === true && sw.alias && sw.alias.includes('删除')) {
    console.log('  PASS: 开关字段类型/默认值/名称正确')
  } else {
    console.log('  FAIL: 开关字段不符')
    process.exitCode = 1
  }

  // 13. PicGo 3.x：transformer 已预填 output（无 imgUrl），上传器必须就地补 imgUrl 且不新增项
  console.log('== 场景13：PicGo 3.x output 预填（就地补 imgUrl）==')
  {
    const holder3 = { registered: null }
    const item = { buffer: Buffer.from('fake'), fileName: 'x.png', extname: '.png' }
    const ctx3 = {
      helper: { uploader: { register(id, u) { holder3.registered = { ...u, name: id } } } },
      getConfig: () => ({ token: 'fake-token', folderMap: 'a=1', folder: '1' }),
      input: ['C:\\tmp\\x.png'],
      output: [item],
      Request: {
        request: async () => ({
          data: { code: '200', msg: '请求成功', data: { url: 'https://img.tucang.cc/api/image/show/abc123', md5: 'abc123' }, success: true },
        }),
      },
    }
    plugin(ctx3).register()
    await holder3.registered.handle.call(holder3.registered, ctx3)
    const total = ctx3.output.length
    const withoutUrl = ctx3.output.filter((i) => !i.imgUrl).length
    console.log('  output 项数:', total, '| 无 imgUrl 项:', withoutUrl, '| imgUrl:', ctx3.output[0] && ctx3.output[0].imgUrl, '| md5:', ctx3.output[0] && ctx3.output[0].md5)
    if (total === 1 && withoutUrl === 0 && ctx3.output[0].imgUrl === 'https://img.tucang.cc/api/image/show/abc123' && ctx3.output[0].md5 === 'abc123') {
      console.log('  PASS: 就地补 imgUrl，未新增项（PicGo 3.x 不会误判失败）')
    } else {
      console.log('  FAIL: 3.x 就地补写不符')
      process.exitCode = 1
    }
  }
}

main().catch((err) => {
  console.error('  UNEXPECTED:', err)
  process.exitCode = 1
})
