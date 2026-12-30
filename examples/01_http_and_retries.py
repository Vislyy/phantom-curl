"""Example 1: TLS-impersonated HTTP requests, retries, cookies, and proxies."""

from phantom_curl import PhantomClient, RetryConfig, StealthConfig


def main() -> None:
    stealth = StealthConfig(
        impersonate="chrome",
        languages=("en-US", "en"),
        extra_headers={"X-App": "phantom-curl-example"},
    )
    retry = RetryConfig(max_attempts=3, backoff_factor=0.2)

    with PhantomClient(stealth_config=stealth, retry_config=retry) as client:
        # GET request with query parameters
        resp = client.get("https://httpbin.org/get", params={"demo": "1"})
        print("GET status:", resp.status_code, "args:", resp.json()["args"])

        # POST JSON request with a per-request retry override (does not mutate client policy)
        post_resp = client.post(
            "https://httpbin.org/post",
            json={"tool": "phantom-curl", "async": False},
            max_attempts=2,
        )
        print("POST echoed JSON:", post_resp.json()["json"])

        # Session cookies persist automatically across requests
        client.get("https://httpbin.org/cookies/set/demo_cookie/hello")
        print("Stored cookies:", dict(client.cookies.items()))


if __name__ == "__main__":
    main()
