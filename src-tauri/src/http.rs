//! HTTP clients kept between requests. reqwest's `Client` is a pool: a request that follows another to the same server within 90 s
//! goes over its connection, instead of paying a new one and its TLS handshake (about 70 ms, and 20 ms of CPU). Each call site
//! keeps its own, with its own limits.

use std::sync::Mutex;
use std::time::{Duration, SystemTime};

/// A client older than this is built again: reqwest reads the system's proxy only then, and one switched on or off must not take
/// a restart of Crest. By the wall clock: `Instant` stands still while a Mac sleeps, and the connections from before it are dead by
/// the time it wakes. Building one costs nothing next to the connection it opens.
const MAX_AGE: Duration = Duration::from_secs(90);

pub(crate) struct Shared {
    build: fn() -> reqwest::ClientBuilder,
    /// The client, and when it was built.
    kept: Mutex<Option<(SystemTime, reqwest::Client)>>,
}

impl Shared {
    pub(crate) const fn new(build: fn() -> reqwest::ClientBuilder) -> Self {
        Self { build, kept: Mutex::new(None) }
    }

    pub(crate) fn get(&self) -> reqwest::Result<reqwest::Client> {
        self.get_at(SystemTime::now())
    }

    fn get_at(&self, now: SystemTime) -> reqwest::Result<reqwest::Client> {
        let mut kept = self.kept.lock().unwrap();
        // A clock set back is an error here, and builds one too.
        if let Some((_, client)) = kept.as_ref().filter(|(built, _)| now.duration_since(*built).is_ok_and(|age| age < MAX_AGE)) {
            return Ok(client.clone());
        }
        let client = (self.build)().build()?;
        *kept = Some((now, client.clone()));
        Ok(client)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    /// A server on this computer that keeps its connections open: its address, and how many it was given.
    fn server() -> (String, Arc<AtomicUsize>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let connections = Arc::new(AtomicUsize::new(0));
        let count = connections.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                count.fetch_add(1, Ordering::SeqCst);
                std::thread::spawn(move || {
                    let mut stream = stream.unwrap();
                    let requests = BufReader::new(stream.try_clone().unwrap()).lines();
                    // An empty line ends each request.
                    for _ in requests.map_while(Result::ok).filter(String::is_empty) {
                        stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok").unwrap();
                    }
                });
            }
        });
        (url, connections)
    }

    /// Three requests one after the other, each through what `client` gives it.
    fn ask_three_times(url: &str, client: impl Fn() -> reqwest::Client) {
        tauri::async_runtime::block_on(async {
            for _ in 0..3 {
                assert_eq!(client().get(url).send().await.unwrap().text().await.unwrap(), "ok");
                // The connection goes back to the pool a moment after the answer.
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        });
    }

    #[test]
    fn requests_in_a_row_share_one_connection() {
        // No proxy: this PC's would stand in between.
        let build = || reqwest::Client::builder().no_proxy();
        let (url, connections) = server();
        ask_three_times(&url, || build().build().unwrap());
        assert_eq!(connections.load(Ordering::SeqCst), 3, "a client per request, as before");
        let (url, connections) = server();
        let kept = Shared::new(build);
        ask_three_times(&url, || kept.get().unwrap());
        assert_eq!(connections.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn an_old_client_is_built_again() {
        static BUILT: AtomicUsize = AtomicUsize::new(0);
        let kept = Shared::new(|| {
            BUILT.fetch_add(1, Ordering::SeqCst);
            reqwest::Client::builder()
        });
        let start = SystemTime::now();
        // The last: the clock set back.
        for (after, built) in [(0, 1), (1, 1), (89, 1), (90, 2), (179, 2), (180, 3), (60, 4)] {
            kept.get_at(start + Duration::from_secs(after)).unwrap();
            assert_eq!(BUILT.load(Ordering::SeqCst), built, "after {after} s");
        }
    }
}
