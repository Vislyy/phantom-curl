"""Example 2: Scraping a JavaScript-rendered page with Page and Element."""

from phantom_curl import OriginPolicy, PhantomClient, StealthConfig


def main() -> None:
    with PhantomClient(
        StealthConfig(impersonate="chrome"),
        origin_policy=OriginPolicy(allow_all_origins=True),
    ) as client:
        with client.new_page() as page:
            resp = page.goto("https://quotes.toscrape.com/js/")
            print(f"Loaded {page.url} ({resp.status_code}) — title: {page.title!r}")

            quotes = page.query_selector_all(".quote .text")
            print(f"Rendered {len(quotes)} quotes via JavaScript:")
            for quote in quotes[:3]:
                print(" -", quote.text)

            print("Script errors:", len(page.script_errors))
            print("Console messages:", len(page.console_messages))


if __name__ == "__main__":
    main()
