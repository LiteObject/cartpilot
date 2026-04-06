import type { ContentToBackgroundMessage } from "../shared/messages";
import { getCurrentSite, isSupportedSite } from "../shared/site";
import { normalizeCapturedSearchResponse } from "../network/normalize";

declare global {
    interface Window {
        __cartpilotNetworkBridgeInstalled__?: boolean;
    }
}

interface RawNetworkCaptureEvent {
    source: "cartpilot-network-capture";
    requestUrl: string;
    requestBodyText: string | null;
    responseBody: unknown;
    capturedAt: number;
}

function isRawNetworkCaptureEvent(value: unknown): value is RawNetworkCaptureEvent {
    if (!value || typeof value !== "object") {
        return false;
    }

    const candidate = value as Partial<RawNetworkCaptureEvent>;
    return candidate.source === "cartpilot-network-capture" && typeof candidate.requestUrl === "string";
}

function injectMainWorldTap(): void {
    if (document.getElementById("cartpilot-network-tap")) {
        return;
    }

    const script = document.createElement("script");
    script.id = "cartpilot-network-tap";
    script.src = chrome.runtime.getURL("content/networkTapMain.js");
    script.async = false;
    script.onload = () => script.remove();

    (document.documentElement ?? document.head ?? document).append(script);
}

async function forwardCaptureToBackground(event: MessageEvent): Promise<void> {
    if (event.source !== window || !isRawNetworkCaptureEvent(event.data)) {
        return;
    }

    const site = getCurrentSite(window.location.href);

    if (!isSupportedSite(site)) {
        return;
    }

    const capture = normalizeCapturedSearchResponse(
        site,
        event.data.requestUrl,
        event.data.responseBody,
        event.data.requestBodyText,
        event.data.capturedAt
    );

    if (!capture || capture.products.length === 0) {
        return;
    }

    console.debug(`CartPilot [${site}]: captured ${capture.products.length} structured products from ${new URL(capture.requestUrl).pathname}.`);

    await chrome.runtime.sendMessage({
        type: "NETWORK_CAPTURE_UPSERT",
        payload: capture
    } satisfies ContentToBackgroundMessage);
}

if (!window.__cartpilotNetworkBridgeInstalled__) {
    window.__cartpilotNetworkBridgeInstalled__ = true;
    window.addEventListener("message", (event) => {
        void forwardCaptureToBackground(event).catch(() => {
            // Silent failure is acceptable because DOM scraping remains the fallback.
        });
    });
    injectMainWorldTap();
}