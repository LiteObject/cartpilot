export {};

declare global {
    interface Window {
        __cartpilotNetworkTapInstalled__?: boolean;
    }
}

interface CartPilotNetworkCapturePayload {
    source: "cartpilot-network-capture";
    requestUrl: string;
    requestBodyText: string | null;
    responseBody: unknown;
    capturedAt: number;
}

function shouldCaptureRequest(url: string): boolean {
    const hostname = window.location.hostname.toLowerCase();

    if (hostname.endsWith("walmart.com")) {
        return /\/orchestra\/snb\/graphql\/Search/i.test(url);
    }

    return false;
}

function toAbsoluteUrl(input: string | URL): string | null {
    try {
        return new URL(String(input), window.location.href).href;
    } catch {
        return null;
    }
}

function readRequestBodyText(body: BodyInit | null | undefined): string | null {
    if (typeof body === "string") {
        return body;
    }

    return null;
}

function postCapture(requestUrl: string, requestBodyText: string | null, responseBody: unknown): void {
    const payload: CartPilotNetworkCapturePayload = {
        source: "cartpilot-network-capture",
        requestUrl,
        requestBodyText,
        responseBody,
        capturedAt: Date.now()
    };

    window.postMessage(payload, "*");
}

function patchFetch(): void {
    const originalFetch = window.fetch.bind(window);

    window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const requestUrl = toAbsoluteUrl(input instanceof Request ? input.url : String(input));
        const requestBodyText = readRequestBodyText(init?.body ?? (input instanceof Request ? undefined : undefined));
        const response = await originalFetch(input, init);

        if (!requestUrl || !shouldCaptureRequest(requestUrl)) {
            return response;
        }

        const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";

        if (!contentType.includes("json")) {
            return response;
        }

        void response.clone().json()
            .then((responseBody) => {
                postCapture(requestUrl, requestBodyText, responseBody);
            })
            .catch(() => {
                // Ignore parse failures and allow DOM fallback.
            });

        return response;
    };
}

function patchXmlHttpRequest(): void {
    const originalOpen = XMLHttpRequest.prototype.open;
    const originalSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function patchedOpen(
        method: string,
        url: string | URL,
        async?: boolean,
        username?: string | null,
        password?: string | null
    ): void {
        const absoluteUrl = toAbsoluteUrl(url);
        if (absoluteUrl) {
            Reflect.set(this, "__cartpilotRequestUrl", absoluteUrl);
        }
        return originalOpen.call(this, method, String(url), async ?? true, username ?? null, password ?? null);
    };

    XMLHttpRequest.prototype.send = function patchedSend(body?: Document | XMLHttpRequestBodyInit | null): void {
        const requestUrl = Reflect.get(this, "__cartpilotRequestUrl") as string | undefined;
        const requestBodyText = typeof body === "string" ? body : null;

        if (requestUrl && shouldCaptureRequest(requestUrl)) {
            this.addEventListener("load", () => {
                if (this.status < 200 || this.status >= 300) {
                    return;
                }

                const contentType = this.getResponseHeader("content-type")?.toLowerCase() ?? "";

                if (!contentType.includes("json") || typeof this.responseText !== "string") {
                    return;
                }

                try {
                    postCapture(requestUrl, requestBodyText, JSON.parse(this.responseText));
                } catch {
                    // Ignore parse failures and allow DOM fallback.
                }
            });
        }

        return originalSend.call(this, body ?? null);
    };
}

if (!window.__cartpilotNetworkTapInstalled__) {
    window.__cartpilotNetworkTapInstalled__ = true;
    patchFetch();
    patchXmlHttpRequest();
}