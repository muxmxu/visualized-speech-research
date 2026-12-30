"""Local, explicitly enabled IPython. The kernel has the user's full permissions."""

import multiprocessing
import os
import secrets
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO

from fastapi import HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field


class Cell(BaseModel):
    source: str = Field(min_length=1, max_length=131072)


def _interact(pipe, url, token):
    # Spawn, never fork the audio server. Only UTF-8 bytes cross the kernel pipe.
    os.environ.update(VSR_URL=url, VSR_TOKEN=token)
    import numpy as np
    from IPython.core.interactiveshell import InteractiveShell
    from traitlets.config import Config

    import vsr

    config = Config()
    config.HistoryManager.hist_file = ":memory:"
    config.InteractiveShell.colors = "nocolor"
    shell = InteractiveShell.instance(config=config, user_ns={"vsr": vsr, "np": np})
    with pipe:
        while True:
            try:
                source = pipe.recv_bytes().decode()
            except EOFError:
                return
            with redirect_stdout(StringIO()) as output, redirect_stderr(output):
                shell.run_cell(source, store_history=True)
            text = output.getvalue()
            if len(text) > 65536:
                text = text[:65536] + "\n[Output truncated at 65536 characters]"
            pipe.send_bytes(text.encode("utf-8", errors="replace"))


class Console:
    """A local server owns one private, resettable namespace, separate from HTTP state."""

    def __init__(self, app, token, key, port):
        host = f"127.0.0.1:{port}"
        origin = f"http://{host}"
        self.process = None
        self.busy = False

        def authorize(request):
            if (
                request.client.host != "127.0.0.1"
                or request.headers.get("host") != host
                or request.headers.get("origin") != origin
                or not secrets.compare_digest(
                    request.headers.get("x-vsr-console", "").encode(), key.encode()
                )
            ):
                raise HTTPException(403, "Use the local tab opened by vsr console")

        @app.post("/api/console")
        async def execute(request: Request, cell: Cell):
            authorize(request)
            if self.busy:
                raise HTTPException(409, "IPython is busy")
            if self.process is None:
                ctx = multiprocessing.get_context("spawn")
                self.pipe, child = ctx.Pipe()
                self.process = ctx.Process(target=_interact, args=(child, origin, token))
                self.process.start()
                child.close()
            self.busy = True
            try:
                await run_in_threadpool(self.pipe.send_bytes, cell.source.encode())
                result = await run_in_threadpool(self.pipe.recv_bytes)
            except (EOFError, OSError) as exc:
                self.close()
                raise HTTPException(409, "IPython stopped. Run a cell to start again.") from exc
            finally:
                self.busy = False
            return {"output": result.decode()}

        @app.delete("/api/console")
        async def reset(request: Request):
            authorize(request)
            self.close()
            return {"ok": True}

    def close(self):
        if self.process is not None:
            self.process.kill()
            self.process.join()
            self.pipe.close()
            self.process.close()
            self.process = None
