"""Example 4: Interactive forms, keyboard press('Enter'), waiting, and StorageState persistence."""

import asyncio

from phantom_curl import AsyncPhantomClient, StealthConfig, StorageState


async def main() -> None:
    async with AsyncPhantomClient(StealthConfig(impersonate="chrome")) as client:
        async with client.new_page() as page:
            await page.goto("https://example.com")

            # Inject a sample interactive search form to demonstrate type(), press(), and wait_for_selector()
            await page.evaluate(
                """
                document.body.innerHTML = `
                    <form id="demo-form">
                        <input id="query" name="q" type="text" />
                        <button type="submit">Search</button>
                    </form>
                    <div id="results"></div>
                `;
                document.getElementById('demo-form').addEventListener('submit', (e) => {
                    e.preventDefault();
                    const q = document.getElementById('query').value;
                    localStorage.setItem('last_query', q);
                    setTimeout(() => {
                        const badge = document.createElement('p');
                        badge.id = 'result-badge';
                        badge.textContent = 'Results for: ' + q;
                        document.getElementById('results').appendChild(badge);
                    }, 30);
                });
                """
            )

            search_input = await page.query_selector("#query")
            assert search_input is not None
            await search_input.type("phantom-curl")
            await search_input.press("Enter")

            badge = await page.wait_for_selector("#result-badge", timeout=2.0)
            print("Rendered:", await badge.text())

        # Export cookies + origin-scoped localStorage as portable JSON
        exported_json = client.export_storage_state().to_json()

    # Restore state into a brand-new client
    async with AsyncPhantomClient(StealthConfig(impersonate="chrome")) as restored:
        restored.import_storage_state(StorageState.from_json(exported_json))
        async with restored.new_page() as page:
            await page.goto("https://example.com")
            print("Restored localStorage.last_query:", await page.eval("localStorage.getItem('last_query')"))


if __name__ == "__main__":
    asyncio.run(main())
