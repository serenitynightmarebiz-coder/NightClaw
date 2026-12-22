import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  parseComputerActParamsJSON,
  parseScreenSnapshotParamsJSON,
  type ComputerActParams,
  type ComputerUseProvider,
} from "openclaw/plugin-sdk/computer-use";
import { KeyedAsyncQueue } from "openclaw/plugin-sdk/keyed-async-queue";
import { canonicalizeBase64 } from "openclaw/plugin-sdk/media-runtime";
import { resolvePreferredOpenClawTmpDir } from "openclaw/plugin-sdk/temp-path";
import { createRastermill } from "rastermill";
import { z } from "zod";
import type { CuaComputerActParams } from "./action-targets.js";
import { CLICK_ACTIONS, normalizeModifiers, parseKeyChord, scalePoint } from "./actions.js";
import {
  assertDisplayUnlocked,
  dwellBeforeAction,
  planActionDwell,
  type ActionDwellInput,
} from "./action-pacing.js";
import {
  assertActionCheckChanged,
  checkScreenChange,
  hashScreenImage,
  screenObservationFromPng,
  type ActionCheckOutcome,
  type ScreenObservation,
} from "./action-check.js";
import { planScrollWheelSteps } from "./desktop-hygiene.js";
import { buildPointerPath, type Point } from "./pointer.js";
import { typeWithProfile } from "./typing.js";
import {
  assertYieldDeskReady,
  buildYieldCheckpoint,
  createYieldMonitor,
  isOwnerPhysicallyActive,
  probePhysicalInputIdleMs,
  readYieldDeskState,
  writeYieldDeskState,
} from "./yield-desk.js";
import {
  ClickButton,
  ScrollDirection,
  createCuaDriver,
  type CuaDriverSession,
  type CuaToolResult,
} from "./driver-client.js";
import {
  actionEnvelope,
  CUA_WIRE_ACTION_NAMES,
  platformActions,
  projectedToolDetails,
} from "./driver-result.js";
import { createLazyCuaExecutionResources } from "./execution-resources.js";
import type { CuaExecutionState } from "./execution-state.js";
import {
  adoptGeneration,
  issueFrame,
  verifyFrame,
  type CuaDesktopGeometry,
  type CuaFrameState,
  type CuaLastFrame,
  type CuaScreenSize,
} from "./frame.js";
import { createCuaMcpDriver } from "./mcp-driver-client.js";
import { closeRecordingExecution } from "./recording-actions.js";
import { handleWindowAct } from "./window-actions.js";

const AVAILABILITY_POLL_MS = 5_000;
const MAX_IMAGE_PIXELS = 40_000_000;
const CUA_DRIVER_ENDPOINT_ENV = "OPENCLAW_CUA_DRIVER_ENDPOINT";

const CuaDriverEndpointSchema = z.strictObject({
  v: z.literal(1),
  socketPath: z.string(),
  binaryPath: z.string(),
});

const DesktopStateSchema = z.object({
  platform: z.string().min(1),
  display: z.string().min(1),
  screenshot_width: z.number().int().positive(),
  screenshot_height: z.number().int().positive(),
  screen_width: z.number().int().positive(),
  screen_height: z.number().int().positive(),
  scale_factor: z.number().positive(),
});

const ScreenSizeSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  scale_factor: z.number().positive(),
});

function resolveMacOsMcpEndpoint(
  env: NodeJS.ProcessEnv,
): { socketPath: string; binaryPath: string } | undefined {
  const rawEndpoint = env[CUA_DRIVER_ENDPOINT_ENV];
  if (!rawEndpoint || Buffer.byteLength(rawEndpoint, "utf8") > 4 * 1024) {
    return undefined;
  }
  try {
    const rawValue: unknown = JSON.parse(rawEndpoint);
    const parsed = CuaDriverEndpointSchema.safeParse(rawValue);
    if (!parsed.success) {
      return undefined;
    }
    const { socketPath, binaryPath } = parsed.data;
    if (
      socketPath.includes("\0") ||
      binaryPath.includes("\0") ||
      !path.isAbsolute(socketPath) ||
      !path.isAbsolute(binaryPath)
    ) {
      return undefined;
    }
    fs.accessSync(binaryPath, fs.constants.X_OK);
    return { socketPath, binaryPath };
  } catch {
    return undefined;
  }
}

function assertPrimaryDisplay(screenIndex: number | undefined): void {
  if (screenIndex !== undefined && screenIndex !== 0) {
    throw new Error(
      "COMPUTER_UNSUPPORTED_DISPLAY: cua-driver controls only the primary display (screenIndex 0)",
    );
  }
}

function assertToolSuccess(result: CuaToolResult, tool: string): CuaToolResult {
  if (result.isError) {
    const code = result.errorCode
      ? `COMPUTER_REFUSED_${result.errorCode}`
      : "COMPUTER_DRIVER_ERROR";
    throw new Error(`${code}: ${result.text || `${tool} failed`}`);
  }
  return result;
}

function structuredContent(result: CuaToolResult, tool: string): Record<string, unknown> {
  return projectedToolDetails(assertToolSuccess(result, tool), tool);
}

function desktopGeometry(result: CuaToolResult): CuaDesktopGeometry {
  const parsed = DesktopStateSchema.safeParse(structuredContent(result, "get_desktop_state"));
  if (!parsed.success) {
    throw new Error("COMPUTER_DRIVER_ERROR: invalid get_desktop_state geometry");
  }
  return {
    platform: parsed.data.platform,
    display: parsed.data.display,
    screenWidth: parsed.data.screen_width,
    screenHeight: parsed.data.screen_height,
    scaleFactor: parsed.data.scale_factor,
    screenshotWidth: parsed.data.screenshot_width,
    screenshotHeight: parsed.data.screenshot_height,
  };
}

function desktopPng(result: CuaToolResult): Buffer {
  const image = result.images.find((entry) => entry.mimeType === "image/png");
  if (!image) {
    throw new Error("COMPUTER_DRIVER_ERROR: get_desktop_state returned no PNG image");
  }
  const canonicalPng = canonicalizeBase64(image.dataBase64);
  if (!canonicalPng) {
    throw new Error("COMPUTER_DRIVER_ERROR: get_desktop_state returned malformed PNG base64");
  }
  return Buffer.from(canonicalPng, "base64");
}

function screenSize(result: CuaToolResult): CuaScreenSize {
  const parsed = ScreenSizeSchema.safeParse(structuredContent(result, "get_screen_size"));
  if (!parsed.success) {
    throw new Error("COMPUTER_DRIVER_ERROR: invalid get_screen_size geometry");
  }
  return {
    width: parsed.data.width,
    height: parsed.data.height,
    scaleFactor: parsed.data.scale_factor,
  };
}

function resolveImageCommand(command: string, env: NodeJS.ProcessEnv): string | null {
  const names =
    process.platform === "win32" && !path.extname(command)
      ? [command, `${command}.exe`, `${command}.cmd`]
      : [command];
  for (const entry of (env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path.resolve(entry, name);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {}
    }
  }
  return null;
}

function createImageProcessor(env: NodeJS.ProcessEnv) {
  return createRastermill({
    execution: "auto",
    limits: { inputPixels: MAX_IMAGE_PIXELS, outputPixels: MAX_IMAGE_PIXELS },
    temp: { rootDir: resolvePreferredOpenClawTmpDir(), prefix: "openclaw-cua-computer-" },
    commandResolver: (command) => resolveImageCommand(command, env),
  });
}

function clickArgs(
  platform: NodeJS.Platform,
  frame: CuaLastFrame,
  params: CuaComputerActParams,
  button: "left" | "right" | "middle",
  count: 1 | 2 | 3,
) {
  const point = scalePoint(frame, params.x, params.y, params.action);
  const modifiers = normalizeModifiers(params.modifiers, platform);
  if (modifiers.length > 0) {
    throw new Error(
      "COMPUTER_UNSUPPORTED_ACTION: modifier-held desktop clicks are unsupported by cua-driver",
    );
  }
  return {
    ...point,
    button: { left: ClickButton.Left, right: ClickButton.Right, middle: ClickButton.Middle }[
      button
    ],
    count,
  };
}

async function currentFrame(
  driver: CuaDriverSession,
  frameState: CuaFrameState,
  params: CuaComputerActParams,
  signal?: AbortSignal,
): Promise<CuaLastFrame> {
  const current = screenSize(await driver.getScreenSize(signal));
  if (driver.generation !== frameState.generation) {
    frameState.lastFrame = undefined;
    throw new Error("COMPUTER_STALE_FRAME: the computer driver reconnected; take a new screenshot");
  }
  return verifyFrame(frameState, params.displayFrameId, current, params.refWidth);
}

function cursorPoint(result: CuaToolResult): Point | undefined {
  const content = result.structuredContent;
  if (!content) {
    return undefined;
  }
  const x = content.x;
  const y = content.y;
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) {
    return undefined;
  }
  return { x, y };
}

function assertSignal(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("COMPUTER_ABORTED: desktop action was stopped");
  }
}

async function assertDisplayUnlockedPreflight(
  driver: CuaDriverSession,
  signal?: AbortSignal,
): Promise<void> {
  const state = await driver.getSessionState(signal);
  assertDisplayUnlocked(state);
}

async function movePointerAlongPath(
  driver: CuaDriverSession,
  from: Point | undefined,
  to: Point,
  mode: "curved" | "teleport" | undefined,
  signal?: AbortSignal,
  cancelSignal?: AbortSignal,
): Promise<CuaToolResult> {
  assertSignal(signal);
  assertSignal(cancelSignal);
  if (mode === "teleport") {
    return driver.moveCursor(to, signal);
  }
  const path = buildPointerPath(from ?? to, to, { mode: "curved" });
  let last: CuaToolResult | undefined;
  for (const point of path) {
    assertSignal(cancelSignal);
    last = await driver.moveCursor(point, signal);
  }
  assertSignal(cancelSignal);
  return last ?? driver.moveCursor(to, signal);
}

type DesktopPacingState = {
  lastObservation?: ScreenObservation;
  completedState?: string;
};

const DESKTOP_MUTATION_ACTIONS = new Set<string>([
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "left_click_drag",
  "scroll",
  "type",
]);

const DESKTOP_DWELL_ACTIONS = new Set<string>([
  "left_click",
  "right_click",
  "middle_click",
  "double_click",
  "triple_click",
  "left_click_drag",
  "scroll",
  "type",
]);

async function observeDesktopScreen(
  driver: CuaDriverSession,
  signal?: AbortSignal,
): Promise<ScreenObservation> {
  const desktop = await driver.getDesktopState(signal);
  const png = desktopPng(desktop);
  return { hash: hashScreenImage(png) };
}

function describeDesktopTarget(params: CuaComputerActParams): string {
  const parts: string[] = [];
  if (params.x !== undefined && params.y !== undefined) {
    parts.push(`(${params.x}, ${params.y})`);
  }
  if (params.fromX !== undefined && params.fromY !== undefined) {
    parts.push(`from (${params.fromX}, ${params.fromY})`);
  }
  if (params.scrollDirection) {
    parts.push(`scroll ${params.scrollDirection}`);
  }
  if (params.keys) {
    parts.push(`keys ${params.keys}`);
  }
  if (params.action === "type") {
    parts.push(`${params.text?.length ?? 0} characters`);
  }
  return parts.length > 0 ? parts.join(" ") : "desktop";
}

function yieldDeskBlockedCheck(action: string): void {
  if (process.env.NIGHTCLAW_YIELD_DESK_FORCE_PAUSED === "1") {
    throw new Error(`COMPUTER_BLOCKED: desk yielded by the owner before ${action}`);
  }
  const state = readYieldDeskState();
  if (!state.enabled) {
    return;
  }
  assertYieldDeskReady(state, action);
}

async function handleDesktopAct(
  platform: NodeJS.Platform,
  driver: CuaDriverSession,
  frameState: CuaFrameState,
  params: ComputerActParams,
  signal?: AbortSignal,
  pacing: DesktopPacingState = {},
): Promise<string> {
  if (!(CUA_WIRE_ACTION_NAMES as readonly string[]).includes(params.action)) {
    throw new Error(`COMPUTER_UNSUPPORTED_ACTION: ${params.action}`);
  }
  const desktopParams = params as CuaComputerActParams & {
    actionCheck?: boolean;
    readingDwell?: "auto" | "off";
  };
  assertPrimaryDisplay(desktopParams.screenIndex);
  if (desktopParams.action === "hold_key") {
    throw new Error("COMPUTER_UNSUPPORTED_ACTION: hold_key; this driver supports key taps only");
  }
  if (desktopParams.action === "left_mouse_down" || desktopParams.action === "left_mouse_up") {
    throw new Error(
      `COMPUTER_UNSUPPORTED_ACTION: ${desktopParams.action}; ` +
        (platform === "linux"
          ? "requires a background window pixel target with windowRef and observationId"
          : "held mouse buttons are unavailable on this platform"),
    );
  }

  await assertDisplayUnlockedPreflight(driver, signal);
  yieldDeskBlockedCheck(String(desktopParams.action));
  const deskBefore = readYieldDeskState();
  if (
    deskBefore.enabled &&
    (await isOwnerPhysicallyActive({ probe: () => probeAsyncOwnerIdle() }))
  ) {
    const idledState = writeYieldDeskState({
      ...deskBefore,
      ownerPresent: true,
      activeAction: String(desktopParams.action),
      checkpoint: buildYieldCheckpoint({
        intendedAction: String(desktopParams.action),
        target: describeDesktopTarget(desktopParams),
        completedState: pacing.completedState ?? "no earlier action completed in this run",
        nextStep: "return control to the owner; continue after the owner is idle or presses Resume",
        pendingApproval: false,
      }),
      updatedAt: Date.now(),
    });
    throw new Error(
      `COMPUTER_BLOCKED: desk yielded while the owner is active before ${desktopParams.action}; checkpoint written at ${idledState.updatedAt}`,
    );
  }

  const linked = new AbortController();
  const forwardAbort = () => {
    linked.abort(
      signal?.reason instanceof Error
        ? signal.reason
        : new Error("COMPUTER_ABORTED: desktop action was stopped"),
    );
  };
  if (signal?.aborted) {
    forwardAbort();
  } else {
    signal?.addEventListener("abort", forwardAbort, { once: true });
  }
  let yieldReason: string | undefined;
  const monitorEnabled = deskBefore.enabled && process.env.NIGHTCLAW_YIELD_DESK_DISABLE_MONITOR !== "1";
  const monitor = monitorEnabled
    ? createYieldMonitor({
        probe: () => probeAsyncOwnerIdle(),
        onYield: () => {
          yieldReason = `owner physical input detected during ${desktopParams.action}`;
          const state = readYieldDeskState();
          writeYieldDeskState({
            ...state,
            ownerPresent: true,
            activeAction: String(desktopParams.action),
            checkpoint: buildYieldCheckpoint({
              intendedAction: String(desktopParams.action),
              target: describeDesktopTarget(desktopParams),
              completedState: pacing.completedState ?? "action was cancelled before completion",
              nextStep: "return control to the owner; resume after the owner is idle or presses Resume",
              pendingApproval: false,
            }),
            updatedAt: Date.now(),
          });
          linked.abort(new Error(`COMPUTER_YIELDED: ${yieldReason}`));
        },
      })
    : undefined;
  const actionSignal = linked.signal;
  const driverSignal = signal;
  const isMutation = DESKTOP_MUTATION_ACTIONS.has(desktopParams.action);
  const actionCheckEnabled = desktopParams.actionCheck !== false;
  let checkOutcome: ActionCheckOutcome | undefined;
  let beforeObservation: ScreenObservation | undefined;

  try {
    if (isMutation && (actionCheckEnabled || DESKTOP_DWELL_ACTIONS.has(desktopParams.action))) {
      if (actionCheckEnabled) {
        beforeObservation = await observeDesktopScreen(driver, driverSignal).catch(() => undefined);
        if (!beforeObservation) {
          throw new Error(
            "COMPUTER_BLOCKED: action check failed: the result is ambiguous because the screen could not be observed before the action",
          );
        }
      } else {
        beforeObservation = await observeDesktopScreen(driver, driverSignal).catch(() => undefined);
      }
    }
    const skipDwell =
      (desktopParams.action === "type" && desktopParams.typingProfile === "instant") ||
      desktopParams.pointerMode === "teleport";
    const explicitDwell = typeof desktopParams.dwellMs === "number";
    const dwellInput: ActionDwellInput = {
      mode: explicitDwell ? "explicit" : desktopParams.readingDwell === "off" ? "off" : "auto",
      ...(explicitDwell ? { explicitMs: desktopParams.dwellMs } : {}),
      skip: skipDwell,
      ...(pacing.lastObservation ? { previousFrameHash: pacing.lastObservation.hash } : {}),
      ...(beforeObservation ? { currentFrameHash: beforeObservation.hash } : {}),
    };
    if (DESKTOP_DWELL_ACTIONS.has(desktopParams.action)) {
      await dwellBeforeAction(planActionDwell(dwellInput), actionSignal);
    }

    let result: CuaToolResult;
    switch (desktopParams.action) {
      case "type": {
        if (!desktopParams.text) {
          throw new Error("COMPUTER_INVALID_REQUEST: text is required for type");
        }
        const typed = await typeWithProfile<CuaToolResult>({
          driver: {
            typeText: (chunk) => driver.typeText(chunk, driverSignal),
            pressKey: (key) => driver.pressKey({ key, modifiers: [] }, driverSignal),
          },
          text: desktopParams.text,
          typing: {
            profile: desktopParams.typingProfile,
            wpm: desktopParams.typingWpm,
            jitter: desktopParams.typingJitter,
            pauseMs: desktopParams.typingPauseMs,
            mistakes: desktopParams.typingMistakes,
          },
          signal: actionSignal,
        });
        result = assertToolSuccess(typed ?? { text: "", images: [], isError: false, degraded: false, rawJson: "{}" }, "type_text");
        break;
      }
      case "key": {
        const chord = parseKeyChord(desktopParams.keys, platform);
        result = assertToolSuccess(await driver.pressKey(chord, driverSignal), "press_key");
        break;
      }
      case "scroll": {
        if (!desktopParams.scrollDirection) {
          throw new Error("COMPUTER_INVALID_REQUEST: scrollDirection is required for scroll");
        }
        if (normalizeModifiers(desktopParams.modifiers, platform).length > 0) {
          throw new Error(
            "COMPUTER_UNSUPPORTED_ACTION: modifier-held scroll is unsupported by cua-driver",
          );
        }
        const frame = await currentFrame(driver, frameState, desktopParams, driverSignal);
        const point = scalePoint(frame, desktopParams.x, desktopParams.y, desktopParams.action);
        const direction = {
          up: ScrollDirection.Up,
          down: ScrollDirection.Down,
          left: ScrollDirection.Left,
          right: ScrollDirection.Right,
        }[desktopParams.scrollDirection];
        const total = Math.min(50, desktopParams.scrollAmount ?? 3);
        let scrollResult: CuaToolResult | undefined;
        for (const step of planScrollWheelSteps(total)) {
          await dwellBeforeAction(step.waitBeforeMs, actionSignal);
          assertSignal(actionSignal);
          scrollResult = await driver.scroll(
            { direction, amount: BigInt(step.amount), ...point },
            driverSignal,
          );
        }
        result = assertToolSuccess(scrollResult!, "scroll");
        break;
      }
      default: {
        const frame = await currentFrame(driver, frameState, desktopParams, driverSignal);
        switch (desktopParams.action) {
          case "left_click":
          case "right_click":
          case "middle_click":
          case "double_click":
          case "triple_click": {
            const { button, count } = CLICK_ACTIONS[desktopParams.action];
            assertSignal(actionSignal);
            result = assertToolSuccess(
              await driver.click(clickArgs(platform, frame, desktopParams, button, count), driverSignal),
              "click",
            );
            break;
          }
          case "mouse_move": {
            const point = scalePoint(frame, desktopParams.x, desktopParams.y, desktopParams.action);
            const cursor = await driver.getCursorPosition(driverSignal).catch(() => undefined);
            const from = cursor ? cursorPoint(cursor) : undefined;
            result = assertToolSuccess(
              await movePointerAlongPath(
                driver,
                from,
                point,
                desktopParams.pointerMode,
                driverSignal,
                actionSignal,
              ),
              "move_cursor",
            );
            break;
          }
          case "left_click_drag": {
            const from = scalePoint(frame, desktopParams.fromX, desktopParams.fromY, "drag start");
            const to = scalePoint(frame, desktopParams.x, desktopParams.y, "drag end");
            if (desktopParams.pointerMode !== "teleport") {
              const cursor = await driver.getCursorPosition(driverSignal).catch(() => undefined);
              await movePointerAlongPath(
                driver,
                cursor ? cursorPoint(cursor) : undefined,
                from,
                "curved",
                driverSignal,
                actionSignal,
              );
            }
            assertSignal(actionSignal);
            result = assertToolSuccess(
              await driver.drag(
                {
                  fromX: from.x,
                  fromY: from.y,
                  toX: to.x,
                  toY: to.y,
                  ...(desktopParams.durationMs === undefined
                    ? {}
                    : { durationMs: BigInt(Math.min(10_000, desktopParams.durationMs)) }),
                },
                driverSignal,
              ),
              "drag",
            );
            break;
          }
          default:
            throw new Error("COMPUTER_UNSUPPORTED_ACTION: unknown action");
        }
      }
    }

    if (yieldReason) {
      throw new Error(`COMPUTER_YIELDED: ${yieldReason}`);
    }
    if (isMutation && actionCheckEnabled && beforeObservation) {
      checkOutcome = await checkScreenChange({
        beforeHash: beforeObservation.hash,
        observe: async () => {
          try {
            return screenObservationFromPng(
              desktopPng(await driver.getDesktopState(actionSignal)),
            );
          } catch {
            return undefined;
          }
        },
        signal: actionSignal,
      });
      assertActionCheckChanged(checkOutcome);
    }
    const afterHash = checkOutcome && "afterHash" in checkOutcome ? checkOutcome.afterHash : undefined;
    if (isMutation) {
      if (afterHash) {
        pacing.lastObservation = { hash: afterHash };
      }
      pacing.completedState = `${desktopParams.action} completed on ${describeDesktopTarget(desktopParams)}`;
    }
    return JSON.stringify(
      actionEnvelope(result, {
        scope: "desktop",
        ...(desktopParams.deliveryMode ? { deliveryModeApplicable: false } : {}),
      }),
    );
  } catch (error) {
    if (yieldReason) {
      throw new Error(`COMPUTER_YIELDED: ${yieldReason}`);
    }
    throw error;
  } finally {
    monitor?.stop();
    signal?.removeEventListener("abort", forwardAbort);
  }
}

async function probeAsyncOwnerIdle(): Promise<number | undefined> {
  return await probePhysicalInputIdleMs();
}

export function createCuaComputerProvider(): ComputerUseProvider {
  const platform = process.platform;
  const env = process.env;
  const macOsEndpoint = platform === "darwin" ? resolveMacOsMcpEndpoint(env) : undefined;
  const generation = `cua-computer-v2:${randomUUID()}`;
  let ownedAvailabilityDriver: CuaDriverSession | undefined;
  let availabilityDisposal: Promise<void> | undefined;
  let stopped = false;
  const createDriver = macOsEndpoint
    ? () => createCuaMcpDriver({ ...macOsEndpoint, env })
    : createCuaDriver;
  const availabilityDriver = () => {
    if (stopped) {
      throw new Error("COMPUTER_DRIVER_UNAVAILABLE: cua-computer is stopping");
    }
    return (ownedAvailabilityDriver ??= createDriver());
  };
  const disposeAvailabilityDriver = () => {
    stopped = true;
    return (availabilityDisposal ??= Promise.resolve().then(async () => {
      const current = ownedAvailabilityDriver;
      ownedAvailabilityDriver = undefined;
      await current?.dispose();
    }));
  };
  const imageProcessor = createImageProcessor(env);
  const isSupportedPlatform =
    platform === "linux" || platform === "win32" || macOsEndpoint !== undefined;
  const isAvailable = () =>
    macOsEndpoint !== undefined || (isSupportedPlatform && availabilityDriver().isAvailable());

  return {
    id: "cua-computer",
    label: "CUA Computer",
    capabilities: () => ({
      contractVersion: 2,
      provider: {
        id: "cua-computer",
        label: "CUA Computer",
        generation,
      },
      actions: platformActions(platform),
      targets: ["screen", "window", "element", "browser"],
      deliveryModes: ["background", "foreground"],
      observations: ["image", "accessibility", "browser"],
      features: { recording: true, agentCursor: false, multiDisplay: false },
    }),
    isAvailable,
    prepare: async () => {
      if (isSupportedPlatform && macOsEndpoint === undefined && !stopped) {
        await availabilityDriver().prepareAvailability?.();
      }
    },
    watchAvailability: (_context, onChange) => {
      let knownAvailable = isAvailable();
      const timer = setInterval(() => {
        availabilityDriver().resetAvailabilityCache();
        const available = isAvailable();
        if (available !== knownAvailable) {
          knownAvailable = available;
          onChange();
        }
      }, AVAILABILITY_POLL_MS);
      timer.unref?.();
      return () => {
        clearInterval(timer);
        return disposeAvailabilityDriver();
      };
    },
    openExecution: async () => {
      if (stopped) {
        throw new Error("COMPUTER_DRIVER_UNAVAILABLE: cua-computer is stopping");
      }
      const executionDriver = createDriver();
      const resources = createLazyCuaExecutionResources();
      const executionState: CuaExecutionState = { resources, recording: {} };
      const queue = new KeyedAsyncQueue();
      const frameState: CuaFrameState = { generation: executionDriver.generation };
      const desktopPacing: DesktopPacingState = {};
      const prepareExecution = async (signal?: AbortSignal) => {
        const assertAuthority = () => {
          signal?.throwIfAborted();
          assertOpen();
        };
        assertAuthority();
        try {
          await executionDriver.prepareExecution?.(signal, assertAuthority);
        } finally {
          if (frameState.generation !== executionDriver.generation) {
            executionState.recording.active = undefined;
          }
        }
        assertAuthority();
        adoptGeneration(frameState, executionDriver.generation);
      };
      let closing = false;
      let closePromise: Promise<void> | undefined;
      const assertOpen = () => {
        if (closing) {
          throw new Error("COMPUTER_DRIVER_UNAVAILABLE: provider execution is closing");
        }
        if (!isSupportedPlatform) {
          throw new Error(
            platform === "darwin"
              ? `COMPUTER_DRIVER_UNAVAILABLE: cua-computer requires app-provided ${CUA_DRIVER_ENDPOINT_ENV}`
              : "COMPUTER_DRIVER_UNAVAILABLE: cua-computer supports macOS, Windows, and Linux",
          );
        }
      };
      return {
        snapshot: async (paramsJSON, signal) =>
          await queue.enqueue("execution", async () => {
            assertOpen();
            const params = parseScreenSnapshotParamsJSON(paramsJSON);
            assertPrimaryDisplay(params.screenIndex);
            await prepareExecution(signal);
            const format = params.format ?? "jpeg";
            const maxWidth = params.maxWidth ?? (format === "png" ? 900 : 1_600);
            const quality = Math.min(1, Math.max(0.05, params.quality ?? 0.72));
            const desktop = await executionDriver.getDesktopState(signal);
            const geometry = desktopGeometry(desktop);
            if (
              platform !== "darwin" &&
              (geometry.screenWidth !== geometry.screenshotWidth ||
                geometry.screenHeight !== geometry.screenshotHeight)
            ) {
              throw new Error(
                "COMPUTER_UNSUPPORTED_DISPLAY: cua-driver reported capture and screen geometry in different pixel spaces",
              );
            }
            const nativePng = desktopPng(desktop);
            let encoded = nativePng;
            let width = geometry.screenshotWidth;
            let height = geometry.screenshotHeight;
            if (format === "jpeg" || Math.max(width, height) > maxWidth) {
              const result = await imageProcessor.encode(nativePng, {
                format,
                ...(format === "jpeg" ? { quality: Math.round(quality * 100) } : {}),
                resize: { maxSide: maxWidth, enlarge: false },
              });
              encoded = result.data;
              width = result.width;
              height = result.height;
            }
            adoptGeneration(frameState, executionDriver.generation);
            const displayFrameId = issueFrame(frameState, geometry, {
              width,
              height,
              referenceWidth: maxWidth,
            });
            return JSON.stringify({
              format,
              base64: encoded.toString("base64"),
              displayFrameId,
              screenIndex: 0,
              width,
              height,
            });
          }),
        act: async (paramsJSON, signal) =>
          await queue.enqueue("execution", async () => {
            assertOpen();
            const params = parseComputerActParamsJSON(paramsJSON);
            await prepareExecution(signal);
            return await handleWindowAct(
              platform,
              executionDriver,
              frameState,
              executionState,
              params,
              (actPlatform, actDriver, actFrameState, actParams, actSignal) =>
                handleDesktopAct(
                  actPlatform,
                  actDriver,
                  actFrameState,
                  actParams,
                  actSignal,
                  desktopPacing,
                ),
              signal,
            );
          }),
        close: async (reason) => {
          if (closePromise) {
            return await closePromise;
          }
          closing = true;
          closePromise = queue.enqueue("execution", async () => {
            let failure: unknown;
            try {
              await closeRecordingExecution({
                driver: executionDriver,
                state: executionState.recording,
                resources,
                reason,
              });
            } catch (error) {
              failure = error;
            }
            await resources.dispose(reason !== "completion").catch((error: unknown) => {
              failure ??= error;
            });
            await executionDriver.dispose().catch((error: unknown) => {
              failure ??= error;
            });
            if (failure) {
              throw failure instanceof Error
                ? failure
                : new Error("CUA Computer cleanup failed", { cause: failure });
            }
          });
          return await closePromise;
        },
      };
    },
  };
}
