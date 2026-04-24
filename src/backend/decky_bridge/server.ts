import { randomBytes, timingSafeEqual } from 'crypto'
import { createServer, IncomingMessage, Server, ServerResponse } from 'http'
import { URL } from 'url'

import { app } from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'graceful-fs'

import {
  addToQueue,
  getQueueInformation
} from 'backend/downloadmanager/downloadqueue'
import { GameStatus, InstallPlatform, Runner } from 'common/types'
import { backendEvents } from 'backend/backend_events'
import { appFolder } from 'backend/constants/paths'
import { GlobalConfig } from 'backend/config'
import { logError, logInfo, LogPrefix, logWarning } from 'backend/logger'
import { gameManagerMap } from 'backend/storeManagers'
import * as LegendaryLibraryManager from 'backend/storeManagers/legendary/library'
import { addNonSteamGame } from 'backend/shortcuts/nonesteamgame/nonesteamgame'
import { join } from 'path'

const bridgeInfoPath = join(appFolder, 'decky-bridge.json')

type RuntimeState = {
  status?: GameStatus['status']
  progress?: GameStatus['progress']
  updatedAt: number
}

const runtimeState = new Map<string, RuntimeState>()
const progressListeners = new Map<string, (payload: GameStatus) => void>()

let server: Server | null = null
let bridgeToken = ''

function writeBridgeInfo(port: number) {
  if (!existsSync(appFolder)) {
    mkdirSync(appFolder, { recursive: true })
  }

  const bridgeInfo = {
    port,
    token: bridgeToken,
    version: 1,
    updatedAt: Date.now()
  }

  writeFileSync(bridgeInfoPath, JSON.stringify(bridgeInfo, null, 2), {
    mode: 0o600
  })
}

function json(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8'
  })
  res.end(JSON.stringify(payload))
}

function ensureProgressListener(appName: string) {
  if (progressListeners.has(appName)) {
    return
  }

  const listener = (payload: GameStatus) => {
    runtimeState.set(payload.appName, {
      status: payload.status,
      progress: payload.progress,
      updatedAt: Date.now()
    })
  }

  backendEvents.on(`progressUpdate-${appName}`, listener)
  progressListeners.set(appName, listener)
}

function onGameStatusUpdate(payload: GameStatus) {
  runtimeState.set(payload.appName, {
    status: payload.status,
    progress: payload.progress,
    updatedAt: Date.now()
  })

  if (payload.status === 'installing' || payload.status === 'updating') {
    ensureProgressListener(payload.appName)
  }

  if (payload.status === 'done' || payload.status === 'error') {
    const state = runtimeState.get(payload.appName)
    runtimeState.set(payload.appName, {
      status: payload.status,
      progress: state?.progress,
      updatedAt: Date.now()
    })
  }
}

function isAuthorized(req: IncomingMessage) {
  const receivedToken = req.headers['x-heroic-decky-token']
  if (!receivedToken || Array.isArray(receivedToken)) {
    return false
  }

  const expected = Buffer.from(bridgeToken)
  const got = Buffer.from(receivedToken)

  if (expected.length !== got.length) {
    return false
  }

  return timingSafeEqual(expected, got)
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks = await new Promise<Buffer[]>((resolve, reject) => {
    const parts: Buffer[] = []

    req.on('data', (chunk) => {
      parts.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })

    req.on('end', () => resolve(parts))
    req.on('error', reject)
  })

  if (!chunks.length) {
    return {}
  }

  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8'))
  if (!parsed || typeof parsed !== 'object') {
    return {}
  }

  return parsed as Record<string, unknown>
}

function defaultInstallPlatform(runner: Runner, appName: string): InstallPlatform {
  if (runner !== 'legendary') {
    return 'Windows'
  }

  const gameInfo = gameManagerMap.legendary.getGameInfo(appName)

  if (gameInfo.install.platform) {
    return gameInfo.install.platform
  }

  if (gameInfo.is_mac_native && process.platform === 'darwin') {
    return 'Mac'
  }

  return 'Windows'
}

function listLegendaryGames() {
  const queueInfo = getQueueInformation()
  const queueByAppName = new Map(
    queueInfo.elements.map((element) => [element.params.appName, element])
  )

  return LegendaryLibraryManager.getListOfGames().map((game) => {
    ensureProgressListener(game.app_name)

    const state = runtimeState.get(game.app_name)
    const queueElement = queueByAppName.get(game.app_name)

    const status =
      state?.status ??
      (queueElement
        ? queueInfo.state === 'running' &&
          queueInfo.elements[0]?.params.appName === game.app_name
          ? 'installing'
          : 'queued'
        : game.is_installed
          ? 'installed'
          : 'notInstalled')

    return {
      appName: game.app_name,
      title: game.title,
      runner: game.runner,
      isInstalled: game.is_installed,
      status,
      progress: state?.progress ?? null,
      boxArt: game.art_cover || game.art_square || game.art_background || ''
    }
  })
}

async function handleInstall(appName: string, req: IncomingMessage, res: ServerResponse) {
  const body = await readBody(req)
  const runner = (body.runner as Runner | undefined) ?? 'legendary'

  const gameInfo = gameManagerMap[runner].getGameInfo(appName)
  if (!gameInfo.app_name) {
    json(res, 404, { error: `Game ${appName} was not found` })
    return
  }

  const defaultPath = GlobalConfig.get().getSettings().defaultInstallPath
  const installPath =
    (typeof body.path === 'string' && body.path) || defaultPath || gameInfo.install.install_path
  if (!installPath) {
    json(res, 400, { error: 'No install path available' })
    return
  }

  const platformToInstall =
    (body.platformToInstall as InstallPlatform | undefined) ??
    defaultInstallPlatform(runner, appName)

  await addToQueue({
    params: {
      appName,
      gameInfo,
      runner,
      path: installPath,
      platformToInstall
    },
    type: 'install',
    addToQueueTime: Date.now(),
    endTime: 0,
    startTime: 0
  })

  ensureProgressListener(appName)

  json(res, 202, {
    queued: true,
    appName,
    runner,
    path: installPath,
    platformToInstall
  })
}

async function handleDelete(appName: string, reqUrl: URL, res: ServerResponse) {
  const runner = (reqUrl.searchParams.get('runner') as Runner | null) ?? 'legendary'

  const uninstallResult = await gameManagerMap[runner].uninstall({
    appName,
    deleteFiles: true,
    shouldRemovePrefix: false
  })

  if (uninstallResult.error || uninstallResult.stderr) {
    json(res, 500, {
      removed: false,
      error: uninstallResult.error || uninstallResult.stderr
    })
    return
  }

  runtimeState.delete(appName)

  json(res, 200, { removed: true, appName, runner })
}

async function handleAddToSteam(appName: string, req: IncomingMessage, res: ServerResponse) {
  const body = await readBody(req)
  const runner = (body.runner as Runner | undefined) ?? 'legendary'
  const gameInfo = gameManagerMap[runner].getGameInfo(appName)

  if (!gameInfo.app_name) {
    json(res, 404, { error: `Game ${appName} was not found` })
    return
  }

  const added = await addNonSteamGame({ gameInfo })
  json(res, 200, { appName, runner, added })
}

async function requestHandler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (!req.url) {
      json(res, 400, { error: 'Missing request URL' })
      return
    }

    const reqUrl = new URL(req.url, 'http://127.0.0.1')
    const method = req.method ?? 'GET'

    if (method === 'GET' && reqUrl.pathname === '/health') {
      json(res, 200, {
        ok: true,
        appName: app.getName(),
        appVersion: app.getVersion()
      })
      return
    }

    if (!isAuthorized(req)) {
      json(res, 401, { error: 'Unauthorized' })
      return
    }

    if (method === 'GET' && reqUrl.pathname === '/games') {
      const runner = (reqUrl.searchParams.get('runner') as Runner | null) ?? 'legendary'
      if (runner !== 'legendary') {
        json(res, 400, { error: 'Only runner=legendary is currently supported' })
        return
      }

      json(res, 200, { games: listLegendaryGames() })
      return
    }

    const gameMatch = reqUrl.pathname.match(/^\/games\/([^/]+)(?:\/(install|add-to-steam))?$/)
    if (!gameMatch) {
      json(res, 404, { error: 'Not found' })
      return
    }

    const appName = decodeURIComponent(gameMatch[1])
    const action = gameMatch[2]

    if (method === 'POST' && action === 'install') {
      await handleInstall(appName, req, res)
      return
    }

    if (method === 'DELETE' && !action) {
      await handleDelete(appName, reqUrl, res)
      return
    }

    if (method === 'POST' && action === 'add-to-steam') {
      await handleAddToSteam(appName, req, res)
      return
    }

    json(res, 405, { error: 'Method not allowed' })
  } catch (error) {
    logError(['Decky bridge request failed:', error], LogPrefix.Backend)
    json(res, 500, { error: 'Internal bridge error' })
  }
}

export function startDeckyBridgeServer() {
  if (server) {
    return
  }

  bridgeToken = randomBytes(24).toString('hex')
  backendEvents.on('gameStatusUpdate', onGameStatusUpdate)

  server = createServer((req, res) => {
    void requestHandler(req, res)
  })

  server.on('error', (error) => {
    logWarning(['Decky bridge server error:', `${error}`], LogPrefix.Backend)
  })

  server.listen(0, '127.0.0.1', () => {
    const address = server?.address()
    if (!address || typeof address === 'string') {
      logError('Decky bridge failed to resolve bound address', LogPrefix.Backend)
      return
    }

    writeBridgeInfo(address.port)
    logInfo(
      ['Decky bridge listening on 127.0.0.1', `${address.port}`],
      LogPrefix.Backend
    )
  })
}

export function stopDeckyBridgeServer() {
  if (!server) {
    return
  }

  backendEvents.off('gameStatusUpdate', onGameStatusUpdate)

  for (const [appName, listener] of progressListeners) {
    backendEvents.off(`progressUpdate-${appName}`, listener)
  }
  progressListeners.clear()
  runtimeState.clear()

  server.close()
  server = null
}
