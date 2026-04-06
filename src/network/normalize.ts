import type {
    CapturedSearchResponse,
    NetworkCaptureMode,
    ProductCandidate,
    StructuredProduct,
    SupportedSite
} from "../shared/types";
import type { ScrapedProduct } from "../siteAdapters/base";
import { normalizeWhitespace, parsePrice } from "../utils/dom";

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toText(value: unknown): string | null {
    if (typeof value !== "string") {
        return null;
    }

    return normalizeWhitespace(value) || null;
}

function toNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }

    if (typeof value === "string") {
        const parsed = Number.parseFloat(value.replace(/,/g, ""));
        return Number.isFinite(parsed) ? parsed : null;
    }

    return null;
}

function getNestedRecord(root: Record<string, unknown>, key: string): Record<string, unknown> | null {
    const value = root[key];
    return isRecord(value) ? value : null;
}

function getNestedArray(root: Record<string, unknown>, key: string): unknown[] {
    const value = root[key];
    return Array.isArray(value) ? value : [];
}

function buildSummary(candidate: Omit<ProductCandidate, "summary">): string {
    const parts = [candidate.title];

    if (candidate.price !== null) {
        parts.push(`$${candidate.price.toFixed(2)}`);
    }

    if (candidate.unitPrice !== null) {
        parts.push(`$${candidate.unitPrice.toFixed(4)}/unit`);
    }

    if (candidate.rating !== null) {
        parts.push(`${candidate.rating.toFixed(1)} stars`);
    }

    return parts.join(" • ");
}

function toAbsoluteProductUrl(site: SupportedSite, value: string | null): string | null {
    if (!value) {
        return null;
    }

    try {
        if (/^https?:\/\//i.test(value)) {
            return new URL(value).href;
        }

        const origin = site === "walmart" ? "https://www.walmart.com" : "https://www.heb.com";
        return new URL(value, origin).href;
    } catch {
        return null;
    }
}

function normalizeProductUrl(site: SupportedSite, value: string | null): string | null {
    const absolute = toAbsoluteProductUrl(site, value);

    if (!absolute) {
        return null;
    }

    try {
        const url = new URL(absolute);
        return `${url.origin}${url.pathname}`;
    } catch {
        return absolute;
    }
}

function extractWalmartItemId(value: string | null): string | null {
    if (!value) {
        return null;
    }

    const match = value.match(/\/ip\/(?:[^/]+\/)?(\d+)/i);
    return match?.[1] ?? null;
}

function looksLikeWalmartProductNode(value: Record<string, unknown>): boolean {
    const title =
        toText(value.name) ??
        toText(value.title) ??
        toText(value.productName) ??
        toText(getNestedRecord(value, "basicInfo")?.name);
    const productId = toText(value.usItemId) ?? toText(value.itemId) ?? toText(value.id);
    const productUrl =
        toText(value.canonicalUrl) ??
        toText(value.productPageUrl) ??
        toText(value.url);
    const priceInfo = getNestedRecord(value, "priceInfo");
    const currentPrice = priceInfo ? getNestedRecord(priceInfo, "currentPrice") : null;
    const hasPrice = Boolean(currentPrice && (toNumber(currentPrice.price) !== null || parsePrice(toText(currentPrice.priceString)) !== null));

    return Boolean(title) && (Boolean(productId) || Boolean(productUrl) || hasPrice);
}

function findLargestProductArray(root: unknown): Record<string, unknown>[] {
    const visited = new Set<object>();
    let best: Record<string, unknown>[] = [];

    const visit = (value: unknown): void => {
        if (!value || typeof value !== "object") {
            return;
        }

        if (visited.has(value as object)) {
            return;
        }

        visited.add(value as object);

        if (Array.isArray(value)) {
            const candidates = value.filter(isRecord).filter(looksLikeWalmartProductNode);

            if (candidates.length >= 2 && candidates.length > best.length) {
                best = candidates;
            }

            value.forEach(visit);
            return;
        }

        Object.values(value).forEach(visit);
    };

    visit(root);
    return best;
}

function parseWalmartPrice(value: Record<string, unknown>): number | null {
    const priceInfo = getNestedRecord(value, "priceInfo");

    if (!priceInfo) {
        return null;
    }

    const currentPrice = getNestedRecord(priceInfo, "currentPrice");
    if (currentPrice) {
        return toNumber(currentPrice.price) ?? parsePrice(toText(currentPrice.priceString));
    }

    return null;
}

function parseWalmartUnitPrice(value: Record<string, unknown>): number | null {
    const priceInfo = getNestedRecord(value, "priceInfo");

    if (!priceInfo) {
        return null;
    }

    const unitPrice = getNestedRecord(priceInfo, "unitPrice");
    if (unitPrice) {
        return toNumber(unitPrice.price) ?? parsePrice(toText(unitPrice.priceString));
    }

    return null;
}

function normalizeWalmartProduct(node: Record<string, unknown>, index: number): StructuredProduct | null {
    const title =
        toText(node.name) ??
        toText(node.title) ??
        toText(node.productName) ??
        toText(getNestedRecord(node, "basicInfo")?.name);

    if (!title) {
        return null;
    }

    const canonicalUrl =
        toText(node.canonicalUrl) ??
        toText(node.productPageUrl) ??
        toText(node.url);
    const price = parseWalmartPrice(node);
    const unitPrice = parseWalmartUnitPrice(node);

    return {
        site: "walmart",
        source: "network",
        productId: toText(node.usItemId) ?? toText(node.itemId) ?? toText(node.id) ?? extractWalmartItemId(canonicalUrl),
        sku: toText(node.sku) ?? toText(node.offerId),
        title,
        brand: toText(node.brand) ?? toText(node.brandName) ?? toText(getNestedRecord(node, "brand")?.name),
        price,
        unitPrice,
        rating: toNumber(node.averageRating) ?? toNumber(node.rating) ?? toNumber(node.customerRating),
        reviewCount: toNumber(node.numberOfReviews) ?? toNumber(node.reviewCount),
        productUrl: toAbsoluteProductUrl("walmart", canonicalUrl),
        imageUrl: toAbsoluteProductUrl(
            "walmart",
            toText(getNestedRecord(node, "imageInfo")?.thumbnailUrl) ??
                toText(getNestedRecord(node, "imageInfo")?.imageUrl) ??
                toText(getNestedArray(getNestedRecord(node, "imageInfo") ?? {}, "allImages")[0] && isRecord(getNestedArray(getNestedRecord(node, "imageInfo") ?? {}, "allImages")[0])
                    ? (getNestedArray(getNestedRecord(node, "imageInfo") ?? {}, "allImages")[0] as Record<string, unknown>).url
                    : null)
        ),
        availability: toText(node.availabilityStatus) ?? toText(node.availabilityText),
        fulfillmentType: toText(node.fulfillmentType),
        rawRank: index
    };
}

function extractQueryTextFromRequestBodyText(requestBodyText: string | null): string | null {
    if (!requestBodyText) {
        return null;
    }

    try {
        const parsed = JSON.parse(requestBodyText) as unknown;

        if (!isRecord(parsed)) {
            return null;
        }

        const queue: unknown[] = [parsed];

        while (queue.length > 0) {
            const current = queue.shift();

            if (Array.isArray(current)) {
                queue.push(...current);
                continue;
            }

            if (!isRecord(current)) {
                continue;
            }

            for (const key of ["query", "queryText", "searchTerm", "keyword", "term"]) {
                const text = toText(current[key]);
                if (text) {
                    return text;
                }
            }

            queue.push(...Object.values(current));
        }
    } catch {
        return null;
    }

    return null;
}

function normalizeWalmartSearchResponse(
    requestUrl: string,
    responseBody: unknown,
    requestBodyText: string | null,
    capturedAt: number
): CapturedSearchResponse | null {
    const productNodes = findLargestProductArray(responseBody);

    if (productNodes.length === 0) {
        return null;
    }

    const products = productNodes
        .map((node, index) => normalizeWalmartProduct(node, index))
        .filter((product): product is StructuredProduct => Boolean(product));

    if (products.length === 0) {
        return null;
    }

    return {
        site: "walmart",
        capturedAt,
        requestUrl,
        queryText: extractQueryTextFromRequestBodyText(requestBodyText),
        products
    };
}

function shouldUseStructuredTitle(scrapedTitle: string, structuredTitle: string): boolean {
    const normalizedScraped = normalizeWhitespace(scrapedTitle).toLowerCase();
    const normalizedStructured = normalizeWhitespace(structuredTitle);

    if (!normalizedStructured) {
        return false;
    }

    if (!normalizedScraped) {
        return true;
    }

    return normalizedScraped.startsWith("$") ||
        normalizedScraped.includes("buy it again") ||
        normalizedScraped.length > normalizedStructured.length + 25;
}

export function normalizeCapturedSearchResponse(
    site: SupportedSite,
    requestUrl: string,
    responseBody: unknown,
    requestBodyText: string | null,
    capturedAt: number
): CapturedSearchResponse | null {
    if (site === "walmart") {
        return normalizeWalmartSearchResponse(requestUrl, responseBody, requestBodyText, capturedAt);
    }

    return null;
}

export function enrichScrapedProducts(
    site: SupportedSite,
    scrapedProducts: ScrapedProduct[],
    structuredProducts: StructuredProduct[],
    mode: NetworkCaptureMode
): { products: ScrapedProduct[]; matchedCount: number } {
    if (site !== "walmart" || structuredProducts.length === 0 || scrapedProducts.length === 0) {
        return { products: scrapedProducts, matchedCount: 0 };
    }

    const byUrl = new Map<string, StructuredProduct>();
    const byProductId = new Map<string, StructuredProduct>();

    for (const product of structuredProducts) {
        const normalizedUrl = normalizeProductUrl(site, product.productUrl);
        if (normalizedUrl && !byUrl.has(normalizedUrl)) {
            byUrl.set(normalizedUrl, product);
        }

        const productId = product.productId ?? extractWalmartItemId(product.productUrl);
        if (productId && !byProductId.has(productId)) {
            byProductId.set(productId, product);
        }
    }

    let matchedCount = 0;
    const products = scrapedProducts.map((scrapedProduct) => {
        const scrapedUrl = normalizeProductUrl(site, scrapedProduct.candidate.productUrl ?? scrapedProduct.link?.href ?? null);
        const scrapedProductId = extractWalmartItemId(scrapedUrl ?? scrapedProduct.link?.href ?? null);
        const structuredMatch =
            (scrapedUrl ? byUrl.get(scrapedUrl) : null) ??
            (scrapedProductId ? byProductId.get(scrapedProductId) : null) ??
            null;

        if (!structuredMatch) {
            return scrapedProduct;
        }

        matchedCount += 1;

        const title = shouldUseStructuredTitle(scrapedProduct.candidate.title, structuredMatch.title) || mode === "prefer-structured"
            ? structuredMatch.title
            : scrapedProduct.candidate.title;
        const candidate: ProductCandidate = {
            ...scrapedProduct.candidate,
            title,
            price: structuredMatch.price ?? scrapedProduct.candidate.price,
            unitPrice: structuredMatch.unitPrice ?? scrapedProduct.candidate.unitPrice,
            rating: structuredMatch.rating ?? scrapedProduct.candidate.rating,
            productUrl: structuredMatch.productUrl ?? scrapedProduct.candidate.productUrl,
            summary: buildSummary({
                ...scrapedProduct.candidate,
                title,
                price: structuredMatch.price ?? scrapedProduct.candidate.price,
                unitPrice: structuredMatch.unitPrice ?? scrapedProduct.candidate.unitPrice,
                rating: structuredMatch.rating ?? scrapedProduct.candidate.rating,
                productUrl: structuredMatch.productUrl ?? scrapedProduct.candidate.productUrl
            })
        };

        return {
            ...scrapedProduct,
            candidate
        };
    });

    return { products, matchedCount };
}