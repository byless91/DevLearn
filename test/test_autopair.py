import socket
import threading

import pytest

from backend import serve
from backend.app.main import schedule_browser_open


@pytest.mark.parametrize(
    ("argv", "env", "stdout_isatty", "expected"),
    [
        ([], {}, True, True),
        ([], {}, False, False),
        (["--open"], {}, False, True),
        (["--open"], {}, True, True),
        (["--no-browser"], {}, True, False),
        (["--no-browser", "--open"], {}, True, False),
        ([], {"DEVLEARN_NO_BROWSER": "1"}, True, False),
        (["--open"], {"DEVLEARN_NO_BROWSER": "1"}, False, False),
        ([], {"DEVLEARN_NO_BROWSER": "0"}, True, True),
        ([], {"DEVLEARN_NO_BROWSER": "0"}, False, False),
    ],
)
def test_should_open_browser_matrix(argv, env, stdout_isatty, expected):
    assert serve.should_open_browser(argv, env, stdout_isatty) is expected


def test_schedule_browser_open_invokes_opener_once_port_is_ready():
    opened: list[str] = []
    called = threading.Event()

    def fake_opener(url: str) -> bool:
        opened.append(url)
        called.set()
        return True

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        port = listener.getsockname()[1]
        stop, thread = schedule_browser_open(
            "AbCdEfGhIjKlMnOp",
            url_base=f"http://127.0.0.1:{port}",
            opener=fake_opener,
            timeout=2.0,
            poll_interval=0.01,
        )
        assert called.wait(timeout=2.0)
        thread.join(timeout=2.0)
        assert not thread.is_alive()
        assert not stop.is_set()
        assert opened == [f"http://127.0.0.1:{port}/#pair=AbCdEfGhIjKlMnOp"]


def test_schedule_browser_open_aborts_immediately_when_stop_event_is_set():
    opened: list[str] = []
    # Reserve and close a port so nothing is listening on it.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        unused_port = probe.getsockname()[1]

    stop_event = threading.Event()
    stop_event.set()
    _, thread = schedule_browser_open(
        "AbCdEfGhIjKlMnOp",
        url_base=f"http://127.0.0.1:{unused_port}",
        opener=opened.append,
        stop_event=stop_event,
        timeout=5.0,
        poll_interval=0.05,
    )
    thread.join(timeout=1.0)
    assert not thread.is_alive()
    assert opened == []


def test_schedule_browser_open_stops_cleanly_on_shutdown_while_polling():
    opened: list[str] = []
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        unused_port = probe.getsockname()[1]

    stop, thread = schedule_browser_open(
        "AbCdEfGhIjKlMnOp",
        url_base=f"http://127.0.0.1:{unused_port}",
        opener=opened.append,
        timeout=5.0,
        poll_interval=0.02,
    )
    stop.set()
    thread.join(timeout=1.5)
    assert not thread.is_alive()
    assert opened == []
