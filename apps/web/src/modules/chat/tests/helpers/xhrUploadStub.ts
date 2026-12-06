/**
 * naru (specs/file-transfer.md P3): composer attachment uploads go through
 * XMLHttpRequest, because it is the only way to watch the bytes go out and move
 * a progress bar. jsdom's XMLHttpRequest would try to reach the network, and a
 * test that stubs `fetch` with a fake server no longer sees the upload at all.
 *
 * This routes XHR back through whatever `fetch` is stubbed with at the moment
 * the request is sent, so the existing fake servers — including the gates they
 * use to hold an upload open — keep working unchanged.
 */
export function installXhrUploadStub(): void {
  class FetchBackedXhr {
    status = 0;
    responseText = '';
    upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;

    private method = 'GET';
    private url = '';
    private headers: Record<string, string> = {};
    private responseHeaders: Headers | null = null;

    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }

    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }

    getResponseHeader(name: string): string | null {
      return this.responseHeaders?.get(name) ?? null;
    }

    send(body?: Document | XMLHttpRequestBodyInit | null) {
      void (async () => {
        try {
          const response = await fetch(this.url, {
            method: this.method,
            headers: this.headers,
            body: body as BodyInit,
          });
          this.status = response.status;
          this.responseHeaders = response.headers;
          this.responseText = await response.text();
          // One tick of "progress" so callers that watch it see the shape they
          // expect; the fake server has no byte stream to report on.
          this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 1 } as ProgressEvent);
          this.onload?.();
        } catch {
          this.onerror?.();
        }
      })();
    }
  }

  globalThis.XMLHttpRequest = FetchBackedXhr as unknown as typeof XMLHttpRequest;
}
