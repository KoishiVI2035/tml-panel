// 共享类型定义

// 面板初始状态
export interface AppState {
  needSetup: boolean    // 是否还没设管理员密码
  authed: boolean       // 是否已登录
  csrf: string | null   // 登录后下发的 CSRF token
  service: string       // tmod 服务名(默认 tmodloader)
  hasSteamKey?: boolean // 是否已配置 Steam Web API Key
  version?: string      // 面板版本
  region?: string       // 区域 profile: intl / cn
  tmodDir?: string | null   // tModLoader 数据目录(登录后下发)
  fsRoot?: string | null    // 文件管理根目录(jail 根; '/'=全盘模式)
  tmlInstalled?: boolean    // tModLoader 本体是否已安装(决定是否显示安装向导)
  steamcmd?: boolean | null // steamcmd 是否已安装(null=未登录)
}

// tmod 服务状态
export interface TmodStatus {
  active: string   // active / inactive / failed ...
  sub: string
  since: string
  mem: string
}

// 文件/目录项
export interface FileItem {
  name: string
  dir: boolean
  size: number
  mtime: number
  link?: boolean
  err?: boolean
}

// 列目录返回
export interface ListResp {
  path: string
  parent: string
  items: FileItem[]
}
