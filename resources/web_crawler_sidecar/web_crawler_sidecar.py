import asyncio
import json
import os
import random
import sys
from typing import Any

from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, LinkPreviewConfig
from crawl4ai.async_crawler_strategy import AsyncPlaywrightCrawlerStrategy
from crawl4ai.browser_manager import BrowserManager
from crawl4ai.content_filter_strategy import PruningContentFilter
from crawl4ai.markdown_generation_strategy import DefaultMarkdownGenerator
from ddgs import DDGS


MAX_SEARCH_RESULTS = 8
MAX_SEARCH_ATTEMPTS = 3
SEARCH_RETRY_BASE_DELAY_SECONDS = 0.4
SEARCH_RETRY_MAX_DELAY_SECONDS = 1.5
SEARCH_RETRY_JITTER_SECONDS = 0.2
SIDECAR_REQUEST_TIMEOUT_SECONDS = 50
FIT_MARKDOWN_THRESHOLD = 0.48
LINK_PREVIEW_MAX_LINKS = 120
LINK_PREVIEW_TIMEOUT_SECONDS = 5
CDP_URL_ENV = "NCURATOR_WEB_CRAWLER_CDP_URL"
CDP_CONTEXT_MARKER_ENV = "NCURATOR_WEB_CRAWLER_CDP_CONTEXT_MARKER_URL"
CRAWLER_SESSION_ID = "ncurator-electron-cdp"


class CrawlFailure(Exception):
    def __init__(self, message: str, data: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.data = data or {}


class ElectronCdpBrowserManager(BrowserManager):
    def __init__(self, context_marker_url: str, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.context_marker_url = context_marker_url
        self.suppress_default_context_setup = False

    async def setup_context(
        self,
        context: Any,
        crawlerRunConfig: CrawlerRunConfig | None = None,
        is_default: bool = False,
    ) -> None:
        if self.suppress_default_context_setup:
            return
        await super().setup_context(context, crawlerRunConfig, is_default)

    async def start(self) -> None:
        self.suppress_default_context_setup = True
        try:
            await super().start()
        finally:
            self.suppress_default_context_setup = False

        matching_targets = []
        for context in self.browser.contexts:
            for page in context.pages:
                if page.url == self.context_marker_url:
                    matching_targets.append((context, page))
        if len(matching_targets) != 1:
            raise RuntimeError(
                "isolated Electron web crawler context was not found over CDP"
            )
        self.default_context, marker_page = matching_targets[0]
        self._mark_page_in_use(marker_page)
        await super().setup_context(self.default_context)


class ElectronCdpCrawlerStrategy(AsyncPlaywrightCrawlerStrategy):
    def __init__(self, context_marker_url: str, browser_config: BrowserConfig) -> None:
        super().__init__(browser_config=browser_config)
        self.browser_manager = ElectronCdpBrowserManager(
            context_marker_url=context_marker_url,
            browser_config=self.browser_config,
            logger=self.logger,
            use_undetected=False,
        )


def read_string(value: Any) -> str | None:
    return value.strip() if isinstance(value, str) and value.strip() else None


def build_crawler_run_config() -> CrawlerRunConfig:
    return CrawlerRunConfig(
        # Electron's CDP context does not support creating a fresh target for
        # every crawl. The sidecar processes requests serially, so one stable
        # Crawl4AI session safely reuses the page across fetches.
        session_id=CRAWLER_SESSION_ID,
        markdown_generator=DefaultMarkdownGenerator(
            content_filter=PruningContentFilter(
                threshold=FIT_MARKDOWN_THRESHOLD,
                preserve_tags=["table", "pre", "code"],
            )
        ),
        score_links=True,
        link_preview_config=LinkPreviewConfig(
            include_internal=True,
            include_external=True,
            include_patterns=["http://*", "https://*"],
            max_links=LINK_PREVIEW_MAX_LINKS,
            timeout=LINK_PREVIEW_TIMEOUT_SECONDS,
        ),
    )


def preview_text(value: str | None) -> str | None:
    # Crawl4AI 0.9.7 feeds UTF-8 bytes back to lxml. Without an HTML charset
    # declaration, lxml can interpret them as Latin-1, leaving C1 controls.
    if value and any("\x80" <= char <= "\x9f" for char in value):
        try:
            return value.encode("latin-1").decode("utf-8")
        except UnicodeError:
            pass
    return value


def link_previews(links: dict[str, list[dict]]) -> list[dict[str, str]]:
    # max_links limits head requests. Links without a preview still have a
    # useful anchor and an intrinsic score from the current page.
    candidates = [*links.get("internal", []), *links.get("external", [])]
    candidates.sort(key=lambda link: link.get("intrinsic_score") or 0, reverse=True)
    previews: list[dict[str, str]] = []
    seen: set[str] = set()
    for link in candidates:
        href = read_string(link.get("href"))
        if not href or not href.startswith(("http://", "https://")) or href in seen:
            continue
        seen.add(href)
        head = link.get("head_data") or {}
        meta = head.get("meta") or {}
        title = preview_text(
            read_string(head.get("title"))
            or read_string(meta.get("og:title"))
            or read_string(meta.get("twitter:title"))
        ) or read_string(link.get("text")) or read_string(link.get("title"))
        description = preview_text(
            read_string(meta.get("description"))
            or read_string(meta.get("og:description"))
            or read_string(meta.get("twitter:description"))
        )
        preview = {"href": href}
        if title:
            preview["title"] = title
        if description and description != title:
            preview["description"] = description
        previews.append(preview)
    return previews


async def handle_crawl(crawler: AsyncWebCrawler, url: str) -> dict[str, Any]:
    result = await crawler.arun(url=url, config=build_crawler_run_config())
    # On redirects status_code describes the first response in the chain.
    status = result.redirected_status_code or result.status_code
    page = {
        "requested_url": url,
        "final_url": result.redirected_url or result.url or url,
        "status_code": status,
    }
    if status is not None and status >= 400:
        raise CrawlFailure(f"网页请求失败：HTTP {status}", page)
    if not result.success:
        raise CrawlFailure(result.error_message or "网页抓取失败", page)

    markdown = result.markdown
    body = None
    if markdown is not None:
        body = read_string(markdown.fit_markdown) or read_string(markdown.raw_markdown)
    if not body:
        raise CrawlFailure("网页正文为空", page)

    return {
        **page,
        "metadata": result.metadata,
        "markdown": body,
        "links": link_previews(result.links),
    }


def normalize_search_result(item: dict[str, Any], rank: int) -> dict[str, Any] | None:
    title = read_string(item.get("title"))
    url = read_string(item.get("href")) or read_string(item.get("url"))
    if not title or not url:
        return None
    result: dict[str, Any] = {
        "rank": rank,
        "title": title,
        "url": url,
    }
    snippet = read_string(item.get("body")) or read_string(item.get("snippet"))
    if snippet:
        result["snippet"] = snippet
    return result


def normalize_search_results(raw_results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    normalized_results: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    for item in raw_results:
        if not isinstance(item, dict):
            continue
        normalized = normalize_search_result(item, len(normalized_results) + 1)
        if not normalized:
            continue
        url = normalized["url"]
        if url in seen_urls:
            continue
        seen_urls.add(url)
        normalized_results.append(normalized)
    return normalized_results


def run_search_once(query: str) -> list[dict[str, Any]]:
    with DDGS() as ddgs:
        return list(ddgs.text(query, max_results=MAX_SEARCH_RESULTS))


def resolve_search_retry_delay(attempt: int) -> float:
    base_delay = min(
        SEARCH_RETRY_MAX_DELAY_SECONDS,
        SEARCH_RETRY_BASE_DELAY_SECONDS * (2 ** max(0, attempt - 1)),
    )
    return base_delay + random.uniform(0, SEARCH_RETRY_JITTER_SECONDS)


def format_search_error(error: Exception | None) -> str:
    if error is None:
        return "unknown error"
    return str(error) or error.__class__.__name__


async def handle_search(query: str) -> dict[str, Any]:
    last_error: Exception | None = None
    for attempt in range(1, MAX_SEARCH_ATTEMPTS + 1):
        try:
            raw_results = await asyncio.to_thread(run_search_once, query)
            normalized_results = normalize_search_results(raw_results)
            if normalized_results:
                return {
                    "query": query,
                    "results": normalized_results,
                }
            last_error = RuntimeError("web search returned no usable results")
        except Exception as error:
            last_error = error

        if attempt < MAX_SEARCH_ATTEMPTS:
            await asyncio.sleep(resolve_search_retry_delay(attempt))

    raise RuntimeError(
        f"web search failed after {MAX_SEARCH_ATTEMPTS} attempts: {format_search_error(last_error)}"
    )


def build_browser_config() -> BrowserConfig:
    cdp_url = read_string(os.environ.get(CDP_URL_ENV))
    if not cdp_url:
        raise RuntimeError(f"missing required environment variable: {CDP_URL_ENV}")
    context_marker_url = read_string(os.environ.get(CDP_CONTEXT_MARKER_ENV))
    if not context_marker_url:
        raise RuntimeError(
            f"missing required environment variable: {CDP_CONTEXT_MARKER_ENV}"
        )
    return BrowserConfig(
        browser_mode="cdp",
        cdp_url=cdp_url,
        cache_cdp_connection=True,
        create_isolated_context=False,
        cdp_cleanup_on_close=True,
        cdp_close_delay=0,
        headless=True,
        verbose=False,
    )


async def process_requests() -> None:
    browser_config = build_browser_config()
    context_marker_url = os.environ[CDP_CONTEXT_MARKER_ENV].strip()
    crawler: AsyncWebCrawler | None = None
    try:
        for line in sys.stdin:
            message = line.strip()
            if not message:
                continue

            request_id = ""
            try:
                request = json.loads(message)
                if not isinstance(request, dict):
                    raise ValueError("invalid request payload")
                request_id = str(request.get("id", "")).strip()
                action = str(request.get("action", "")).strip()
                if not request_id:
                    raise ValueError("missing request id")
                if action not in {"crawl", "search"}:
                    raise ValueError(f"unsupported action: {action}")
                input_payload = request.get("input", {})
                if not isinstance(input_payload, dict):
                    raise ValueError("invalid input payload")
                if action == "crawl":
                    url = read_string(input_payload.get("url"))
                    if not url:
                        raise ValueError("missing crawl url")
                    if crawler is None:
                        crawler = AsyncWebCrawler(
                            crawler_strategy=ElectronCdpCrawlerStrategy(
                                context_marker_url=context_marker_url,
                                browser_config=browser_config,
                            ),
                            config=browser_config,
                        )
                        await asyncio.wait_for(
                            crawler.start(), timeout=SIDECAR_REQUEST_TIMEOUT_SECONDS
                        )
                    data = await asyncio.wait_for(
                        handle_crawl(crawler, url),
                        timeout=SIDECAR_REQUEST_TIMEOUT_SECONDS,
                    )
                else:
                    query = read_string(input_payload.get("query"))
                    if not query:
                        raise ValueError("missing search query")
                    data = await asyncio.wait_for(
                        handle_search(query), timeout=SIDECAR_REQUEST_TIMEOUT_SECONDS
                    )
                response = {"id": request_id, "ok": True, "data": data}
            except CrawlFailure as error:
                response = {
                    "id": request_id,
                    "ok": False,
                    "error": str(error),
                    "data": error.data,
                }
            except Exception as error:
                response = {
                    "id": request_id,
                    "ok": False,
                    "error": str(error),
                }

            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()
    finally:
        if crawler is not None:
            await crawler.close()


def configure_stdio_utf8() -> None:
    # On zh-CN Windows the interpreter defaults stdio to GBK (cp936). Node writes
    # requests as UTF-8, so non-ASCII queries get mis-decoded into lone surrogates
    # and every search fails with UnicodeEncodeError. Force UTF-8 on both streams.
    for stream in (sys.stdin, sys.stdout):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8")


def main() -> None:
    configure_stdio_utf8()
    asyncio.run(process_requests())


if __name__ == "__main__":
    main()
