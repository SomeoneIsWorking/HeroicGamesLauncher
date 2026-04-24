import './index.scss'

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'

import ContextProvider from 'frontend/state/ContextProvider'
import { launch, sendKill } from 'frontend/helpers'
import { getImageFormatting } from '../Library/components/GameCard/constants'
import { CachedImage } from 'frontend/components/UI'
import UninstallModal from 'frontend/components/UI/UninstallModal'
import fallBackImage from 'frontend/assets/heroic_card.jpg'
import HeroicIcon from 'frontend/assets/heroic-icon.svg?react'
import { openInstallGameModal } from 'frontend/state/InstallGameModal'

import ControllerHints from './components/ControllerHints'
import LaunchOverlay from './components/LaunchOverlay'
import UpdateNotice from './components/UpdateNotice'
import {
  BTN_A,
  BTN_BACK,
  BTN_L1,
  BTN_R1,
  BTN_R2,
  BTN_X,
  BTN_Y,
  getBackButtonLabel
} from './controller'
import {
  useCancelOnHold,
  useColumnCount,
  useGamepadButtonHold,
  useGamepadButtonPress,
  useGamepadInfo
} from './hooks'

import type { GameInfo, Runner } from 'common/types'

const CANCEL_HOLD_MS = 3000

type StoreKey = Runner | 'all'

export default function ConsoleMode() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const {
    epic,
    gog,
    amazon,
    zoom,
    sideloadedLibrary,
    showDialogModal,
    refreshLibrary,
    refreshing,
    gameUpdates
  } = useContext(ContextProvider)

  const [activeStore, setActiveStore] = useState<StoreKey>('all')
  const [ascending, setAscending] = useState(true)
  const [focusedIndex, setFocusedIndex] = useState(0)
  const [launchingGame, setLaunchingGame] = useState<GameInfo | null>(null)
  const [updateNoticeGame, setUpdateNoticeGame] = useState<GameInfo | null>(
    null
  )
  const [searchQuery, setSearchQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [uninstallTarget, setUninstallTarget] = useState<GameInfo | null>(null)
  const [actionMenuOpen, setActionMenuOpen] = useState(false)
  const [steamActionBusy, setSteamActionBusy] = useState(false)
  const [focusedAddedToSteam, setFocusedAddedToSteam] = useState(false)

  const { connected: gamepadConnected, layout: controllerLayout } =
    useGamepadInfo()
  const backButtonLabel = getBackButtonLabel(controllerLayout)

  const cardRefs = useRef<Array<HTMLButtonElement | null>>([])
  const gridRef = useRef<HTMLDivElement | null>(null)
  const topBarRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    window.api.setFullscreen(true)
    if (
      !refreshing &&
      epic.library.length === 0 &&
      gog.library.length === 0 &&
      amazon.library.length === 0 &&
      zoom.library.length === 0
    ) {
      void refreshLibrary({ runInBackground: true })
    }
    return () => {
      window.api.setFullscreen(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const allLibraryGames = useMemo<GameInfo[]>(() => {
    const all: GameInfo[] = [
      ...epic.library,
      ...gog.library,
      ...amazon.library,
      ...zoom.library,
      ...sideloadedLibrary
    ]
    return all.filter((g) => !g.install?.is_dlc && !g.thirdPartyManagedApp)
  }, [
    epic.library,
    gog.library,
    amazon.library,
    zoom.library,
    sideloadedLibrary
  ])

  const visibleGames = useMemo(() => {
    let list = showAll
      ? allLibraryGames
      : allLibraryGames.filter((g) => g.is_installed)
    if (activeStore !== 'all') {
      list = list.filter((g) => g.runner === activeStore)
    }
    const q = searchQuery.trim().toLowerCase()
    if (q) {
      list = list.filter((g) => g.title.toLowerCase().includes(q))
    }
    return [...list].sort((a, b) => {
      const cmp = a.title.localeCompare(b.title)
      return ascending ? cmp : -cmp
    })
  }, [allLibraryGames, showAll, activeStore, searchQuery, ascending])

  const storesWithGames = useMemo(() => {
    const source = showAll
      ? allLibraryGames
      : allLibraryGames.filter((g) => g.is_installed)
    const set = new Set<Runner>()
    for (const g of source) set.add(g.runner)
    return set
  }, [allLibraryGames, showAll])

  const storeFilters = useMemo<
    { key: StoreKey; label: string; enabled: boolean }[]
  >(
    () => [
      {
        key: 'all',
        label: t('console.filter.all', 'All'),
        enabled: storesWithGames.size > 0
      },
      {
        key: 'legendary',
        label: 'Epic',
        enabled: storesWithGames.has('legendary')
      },
      { key: 'gog', label: 'GOG', enabled: storesWithGames.has('gog') },
      { key: 'nile', label: 'Amazon', enabled: storesWithGames.has('nile') },
      {
        key: 'sideload',
        label: t('console.filter.sideload', 'Other'),
        enabled: storesWithGames.has('sideload')
      },
      { key: 'zoom', label: 'ZOOM', enabled: storesWithGames.has('zoom') }
    ],
    [t, storesWithGames]
  )

  const enabledStoreKeys = useMemo(
    () => storeFilters.filter((f) => f.enabled).map((f) => f.key),
    [storeFilters]
  )

  useEffect(() => {
    if (activeStore !== 'all' && !enabledStoreKeys.includes(activeStore)) {
      setActiveStore('all')
    }
  }, [enabledStoreKeys, activeStore])

  const columns = useColumnCount(cardRefs, visibleGames.length)
  const focusedGame = visibleGames[focusedIndex] ?? null

  useEffect(() => {
    if (focusedIndex >= visibleGames.length) {
      setFocusedIndex(Math.max(0, visibleGames.length - 1))
    }
  }, [visibleGames.length, focusedIndex])

  useEffect(() => {
    const btn = cardRefs.current[focusedIndex]
    if (!btn) return
    if (document.activeElement !== btn) {
      btn.focus({ preventScroll: true })
    }
    btn.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [focusedIndex, visibleGames.length])

  const cycleStore = useCallback(
    (direction: 1 | -1) => {
      if (enabledStoreKeys.length === 0) return
      const idx = enabledStoreKeys.indexOf(activeStore)
      const next =
        (idx + direction + enabledStoreKeys.length) % enabledStoreKeys.length
      setActiveStore(enabledStoreKeys[next])
    },
    [enabledStoreKeys, activeStore]
  )

  const quit = useCallback(() => navigate('/'), [navigate])

  const launchGame = useCallback(
    async (game: GameInfo) => {
      if (launchingGame || updateNoticeGame) return
      if (gameUpdates.includes(game.app_name)) {
        setUpdateNoticeGame(game)
        return
      }
      setLaunchingGame(game)
      try {
        await launch({
          appName: game.app_name,
          t,
          runner: game.runner as Runner,
          hasUpdate: false,
          showDialogModal
        })
      } finally {
        setLaunchingGame(null)
      }
    },
    [launchingGame, updateNoticeGame, gameUpdates, showDialogModal, t]
  )

  const activateGame = useCallback(
    (game: GameInfo) => {
      if (game.is_installed) {
        void launchGame(game)
      } else {
        openInstallGameModal({
          appName: game.app_name,
          runner: game.runner as Runner,
          gameInfo: game
        })
      }
    },
    [launchGame]
  )

  const handleSecondaryAction = useCallback((game: GameInfo) => {
    if (game.is_installed) {
      setUninstallTarget(game)
    } else {
      openInstallGameModal({
        appName: game.app_name,
        runner: game.runner as Runner,
        gameInfo: game
      })
    }
  }, [])

  const openActionMenu = useCallback(() => {
    if (!focusedGame) return
    setActionMenuOpen(true)
  }, [focusedGame])

  const closeActionMenu = useCallback(() => setActionMenuOpen(false), [])

  const handleOptionsAction = useCallback(() => {
    if (!focusedGame) return
    closeActionMenu()
    navigate(`/gamepage/${focusedGame.runner}/${focusedGame.app_name}`)
  }, [focusedGame, closeActionMenu, navigate])

  const handleSteamAction = useCallback(async () => {
    if (!focusedGame || !focusedGame.is_installed || steamActionBusy) return
    setSteamActionBusy(true)
    try {
      if (focusedAddedToSteam) {
        await window.api.removeFromSteam(
          focusedGame.app_name,
          focusedGame.runner as Runner
        )
        setFocusedAddedToSteam(false)
      } else {
        const added = await window.api.addToSteam(
          focusedGame.app_name,
          focusedGame.runner as Runner
        )
        setFocusedAddedToSteam(added)
      }
    } finally {
      setSteamActionBusy(false)
    }
  }, [focusedGame, focusedAddedToSteam, steamActionBusy])

  useEffect(() => {
    if (!focusedGame?.is_installed) {
      setFocusedAddedToSteam(false)
      return
    }
    let active = true
    window.api
      .isAddedToSteam(focusedGame.app_name, focusedGame.runner as Runner)
      .then((added) => {
        if (active) setFocusedAddedToSteam(added)
      })
    return () => {
      active = false
    }
  }, [focusedGame?.app_name, focusedGame?.runner, focusedGame?.is_installed])

  // Hold-to-cancel for in-flight launches. Triggered by Escape (keyboard) or
  // the back button (gamepad); fires `sendKill` after CANCEL_HOLD_MS.
  const { holdStart, startHold, stopHold } = useCancelOnHold({
    active: !!launchingGame,
    holdMs: CANCEL_HOLD_MS,
    onCancel: () => {
      if (launchingGame)
        void sendKill(launchingGame.app_name, launchingGame.runner)
    }
  })

  const onTopBarKeyDown = (e: React.KeyboardEvent) => {
    if (launchingGame || updateNoticeGame) return
    const root = topBarRef.current
    if (!root) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      cardRefs.current[focusedIndex]?.focus()
      return
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const btns = Array.from(
        root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
      )
      const active = document.activeElement as HTMLButtonElement | null
      const idx = active ? btns.indexOf(active) : -1
      if (idx === -1 || btns.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      const delta = e.key === 'ArrowRight' ? 1 : -1
      const next = (idx + delta + btns.length) % btns.length
      btns[next].focus()
    }
  }

  const onGridKeyDown = (e: React.KeyboardEvent) => {
    if (visibleGames.length === 0 || launchingGame || updateNoticeGame) return

    if (actionMenuOpen) {
      if (e.key === 'Escape') {
        e.preventDefault()
        closeActionMenu()
      }
      return
    }

    const last = visibleGames.length - 1
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      e.stopPropagation()
      setFocusedIndex((i) => Math.min(i + 1, last))
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      e.stopPropagation()
      setFocusedIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      setFocusedIndex((i) => Math.min(i + columns, last))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      if (focusedIndex < columns) {
        const first = topBarRef.current?.querySelector<HTMLButtonElement>(
          'button:not(:disabled)'
        )
        first?.focus()
      } else {
        setFocusedIndex((i) => Math.max(i - columns, 0))
      }
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const g = visibleGames[focusedIndex]
      if (g) activateGame(g)
    } else if (e.key === 'Delete') {
      e.preventDefault()
      const g = visibleGames[focusedIndex]
      if (g?.is_installed) setUninstallTarget(g)
    } else if (e.key.toLowerCase() === 'x') {
      e.preventDefault()
      openActionMenu()
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typing while the grid is focused jumps to the search input
      if (searchRef.current) {
        searchRef.current.focus()
        setSearchQuery((prev) => prev + e.key)
      }
    }
  }

  // Escape quits when idle; hold it while launching to cancel.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      if (actionMenuOpen) {
        closeActionMenu()
        return
      }
      if (!launchingGame) quit()
      else if (!e.repeat) startHold()
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stopHold()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [quit, launchingGame, startHold, stopHold, actionMenuOpen, closeActionMenu])

  // Read by gamepad.ts to block the Guide/back buttons during launch.
  useEffect(() => {
    if (!launchingGame) return
    document.body.classList.add('console-launching')
    return () => document.body.classList.remove('console-launching')
  }, [launchingGame])

  const idle =
    !launchingGame && !updateNoticeGame && !uninstallTarget && !actionMenuOpen
  const toggleSort = useCallback(() => setAscending((v) => !v), [])

  useGamepadButtonPress(BTN_L1, () => cycleStore(-1), idle)
  useGamepadButtonPress(BTN_R1, () => cycleStore(1), idle)
  useGamepadButtonPress(BTN_R2, toggleSort, idle)
  useGamepadButtonPress(
    BTN_A,
    () => {
      const game = visibleGames[focusedIndex]
      if (game) activateGame(game)
    },
    idle
  )
  useGamepadButtonPress(BTN_X, openActionMenu, idle)
  useGamepadButtonPress(
    BTN_Y,
    () => {
      const game = visibleGames[focusedIndex]
      if (game) handleSecondaryAction(game)
    },
    idle
  )
  useGamepadButtonHold(
    BTN_BACK,
    (held) => (held ? startHold() : stopHold()),
    !!launchingGame
  )

  return (
    <div className={classNames('ConsoleMode', { launching: !!launchingGame })}>
      <div
        className="consoleTopBar"
        ref={topBarRef}
        onKeyDown={onTopBarKeyDown}
      >
        <HeroicIcon className="consoleLogo" />
        <div className="consoleFilters">
          {storeFilters
            .filter((f) => f.enabled)
            .map((f) => (
              <button
                key={f.key}
                className={classNames('consoleChip', {
                  active: activeStore === f.key
                })}
                onClick={() => setActiveStore(f.key)}
                disabled={!!launchingGame}
              >
                {f.label}
              </button>
            ))}
        </div>
        <div className="consoleTopRight">
          <input
            ref={searchRef}
            type="search"
            className="consoleSearch"
            placeholder={t('console.search.placeholder', 'Search…')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            disabled={!!launchingGame}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                if (searchQuery) {
                  setSearchQuery('')
                  e.stopPropagation()
                }
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                cardRefs.current[focusedIndex]?.focus()
              }
            }}
          />
          <button
            className={classNames('consoleChip', { active: showAll })}
            onClick={() => setShowAll((v) => !v)}
            disabled={!!launchingGame}
          >
            {showAll
              ? t('console.showAll', 'All Games')
              : t('console.showInstalled', 'Installed')}
          </button>
          <button
            className="consoleChip"
            onClick={toggleSort}
            aria-label={t('console.sort', 'Sort')}
            disabled={!!launchingGame}
          >
            {ascending ? 'A → Z' : 'Z → A'}
          </button>
          <button
            className="consoleQuitButton"
            onClick={quit}
            disabled={!!launchingGame}
          >
            {t('console.quit', 'Quit Console')}
          </button>
          <button
            className="consoleQuitButton danger"
            onClick={() => window.api.quit()}
            disabled={!!launchingGame}
          >
            {t('console.quitApp', 'Quit App')}
          </button>
        </div>
      </div>

      <div className="consoleTitleBar">
        {visibleGames[focusedIndex] && (
          <h1 className="consoleFocusTitle">
            {visibleGames[focusedIndex].title}
          </h1>
        )}
      </div>

      <div className="consoleStage">
        {visibleGames.length === 0 ? (
          <div className="consoleEmpty">
            {refreshing
              ? t('console.loading', 'Loading your library…')
              : searchQuery
                ? t('console.empty.search', 'No games match your search.')
                : !showAll
                  ? t(
                      'console.empty.installed',
                      'No installed games. Switch to "All Games" to browse and install.'
                    )
                  : t('console.empty', 'Your library is empty.')}
          </div>
        ) : (
          <div
            className="consoleGridScroller"
            ref={gridRef}
            role="listbox"
            aria-label={t('console.games', 'Installed games')}
            onKeyDown={onGridKeyDown}
          >
            <div className="consoleGrid">
              {visibleGames.map((game, i) => {
                const isFocused = i === focusedIndex
                const needsUpdate = gameUpdates.includes(game.app_name)
                const isInstalled = game.is_installed
                return (
                  <button
                    key={`${game.runner}-${game.app_name}`}
                    ref={(el) => {
                      cardRefs.current[i] = el
                    }}
                    className={classNames('consoleCard', {
                      focused: isFocused,
                      'not-installed': !isInstalled
                    })}
                    tabIndex={isFocused ? 0 : -1}
                    onClick={() => {
                      if (isFocused) activateGame(game)
                      else setFocusedIndex(i)
                    }}
                    onMouseEnter={() => setFocusedIndex(i)}
                    onFocus={() => setFocusedIndex(i)}
                  >
                    <CachedImage
                      src={
                        getImageFormatting(game.art_square, game.runner) ||
                        fallBackImage
                      }
                      alt={game.title}
                      className="consoleCardArt"
                    />
                    {needsUpdate && (
                      <span className="consoleCardBadge">
                        {t('console.card.needsUpdate', 'Needs update')}
                      </span>
                    )}
                    {!isInstalled && (
                      <span className="consoleCardBadge install">
                        {t('console.card.notInstalled', 'Install')}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>

      <div className="consoleFooter">
        {gamepadConnected && !launchingGame && (
          <ControllerHints
            layout={controllerLayout}
            focusedGameInstalled={visibleGames[focusedIndex]?.is_installed}
            menuOpen={actionMenuOpen}
          />
        )}
      </div>

      {actionMenuOpen && focusedGame && (
        <div className="consoleActionMenuOverlay" role="dialog" aria-modal="true">
          <div className="consoleActionMenu">
            <div className="consoleActionTitle">{focusedGame.title}</div>
            <button
              className="consoleActionButton"
              onClick={() => {
                closeActionMenu()
                handleSecondaryAction(focusedGame)
              }}
            >
              {focusedGame.is_installed
                ? t('console.menu.uninstall', 'Uninstall')
                : t('console.menu.install', 'Install')}
            </button>
            <button
              className="consoleActionButton"
              onClick={() => void handleSteamAction()}
              disabled={!focusedGame.is_installed || steamActionBusy}
            >
              {focusedAddedToSteam
                ? t('console.menu.removeFromSteam', 'Remove from Steam')
                : t('console.menu.addToSteam', 'Add to Steam')}
            </button>
            <button className="consoleActionButton" onClick={handleOptionsAction}>
              {t('console.menu.options', 'Options')}
            </button>
            <button className="consoleActionButton danger" onClick={closeActionMenu}>
              {t('box.close', 'Close')}
            </button>
          </div>
        </div>
      )}

      {launchingGame && (
        <LaunchOverlay
          game={launchingGame}
          holdStart={holdStart}
          gamepadConnected={gamepadConnected}
          backButtonLabel={backButtonLabel}
        />
      )}

      {updateNoticeGame && (
        <UpdateNotice
          game={updateNoticeGame}
          onDismiss={() => setUpdateNoticeGame(null)}
          gamepadConnected={gamepadConnected}
          backButtonLabel={backButtonLabel}
        />
      )}

      {uninstallTarget && (
        <UninstallModal
          appName={uninstallTarget.app_name}
          runner={uninstallTarget.runner as Runner}
          isDlc={false}
          onClose={() => setUninstallTarget(null)}
        />
      )}
    </div>
  )
}
