<?php
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');

const MIN_RADIUS_NM = 1;
const MAX_RADIUS_NM = 50;
const DEFAULT_RADIUS_NM = 15;
const FLIGHTS_CACHE_TTL = 5;
const ROUTE_CACHE_TTL = 3600;
const ROUTE_NOT_FOUND_TTL = 600;
const GC_INTERVAL_SEC = 600;

function get_cache_dir(): string {
    $dir = sys_get_temp_dir() . '/ufb_cache_' . substr(md5(__DIR__), 0, 12);
    if (!is_dir($dir)) {
        @mkdir($dir, 0700, true);
    }
    return $dir;
}

function maybe_gc_cache(string $cacheDir): void {
    $stampFile = $cacheDir . '/.gc_stamp';
    $now = time();
    if (file_exists($stampFile) && ($now - @filemtime($stampFile)) < GC_INTERVAL_SEC) {
        return;
    }
    @touch($stampFile);

    $files = @glob($cacheDir . '/ufb_*.json');
    if (!is_array($files)) {
        return;
    }
    foreach ($files as $file) {
        $mtime = @filemtime($file);
        if ($mtime === false) {
            continue;
        }
        $age = $now - $mtime;
        $base = basename($file);
        if (strpos($base, 'ufb_flights_') === 0 && $age > 60) {
            @unlink($file);
        } elseif (strpos($base, 'ufb_route_404_') === 0 && $age > ROUTE_NOT_FOUND_TTL) {
            @unlink($file);
        } elseif (strpos($base, 'ufb_route_') === 0 && $age > ROUTE_CACHE_TTL) {
            @unlink($file);
        }
    }
}

function fetch_url(string $url, int $timeout = 4): array {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_MAXREDIRS => 3,
        CURLOPT_CONNECTTIMEOUT => min(2, $timeout),
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_USERAGENT => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        CURLOPT_HTTPHEADER => ['Accept: application/json'],
    ]);
    $body = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err  = curl_error($ch);
    curl_close($ch);
    return ['code' => $code, 'body' => $body, 'error' => $err];
}

function is_valid_json(string $body): bool {
    if ($body === '') {
        return false;
    }
    json_decode($body);
    return json_last_error() === JSON_ERROR_NONE;
}

$cacheDir = get_cache_dir();
maybe_gc_cache($cacheDir);

$type = $_GET['type'] ?? 'flights';

// 1. 航空機データ取得（5秒ファイルキャッシュ＋3段階フォールバック）
if ($type === 'flights') {
    $lat = filter_input(INPUT_GET, 'lat', FILTER_VALIDATE_FLOAT);
    $lon = filter_input(INPUT_GET, 'lon', FILTER_VALIDATE_FLOAT);

    if ($lat === null || $lat === false || $lon === null || $lon === false ||
        !is_finite($lat) || !is_finite($lon) ||
        $lat < -90.0 || $lat > 90.0 || $lon < -180.0 || $lon > 180.0) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid coordinates']);
        exit;
    }

    if (isset($_GET['radius']) && $_GET['radius'] !== '') {
        $radius = filter_input(INPUT_GET, 'radius', FILTER_VALIDATE_INT);
        if ($radius === false || $radius === null || $radius < MIN_RADIUS_NM || $radius > MAX_RADIUS_NM) {
            http_response_code(400);
            echo json_encode(['error' => 'Invalid radius']);
            exit;
        }
    } else {
        $radius = DEFAULT_RADIUS_NM;
    }

    // 座標を小数点2桁（約1km単位）に丸めてキャッシュキー化（共有ヒット率向上）
    $cacheKey  = md5(number_format(round($lat, 2), 2, '.', '') . '_' . number_format(round($lon, 2), 2, '.', '') . '_' . $radius);
    $cacheFile = $cacheDir . "/ufb_flights_{$cacheKey}.json";

    if (file_exists($cacheFile) && (time() - @filemtime($cacheFile)) < FLIGHTS_CACHE_TTL) {
        $cached = @file_get_contents($cacheFile);
        if ($cached !== false && $cached !== '') {
            echo $cached;
            exit;
        }
    }

    $latStr = number_format($lat, 4, '.', '');
    $lonStr = number_format($lon, 4, '.', '');

    // opendata.adsb.fi を最優先に配置
    $urls = [
        "https://opendata.adsb.fi/api/v2/lat/{$latStr}/lon/{$lonStr}/dist/{$radius}",
        "https://api.adsb.lol/v2/point/{$latStr}/{$lonStr}/{$radius}",
        "https://api.airplanes.live/v2/point/{$latStr}/{$lonStr}/{$radius}",
    ];

    foreach ($urls as $url) {
        $res = fetch_url($url, 4);
        if ($res['code'] === 200 && is_string($res['body']) && is_valid_json($res['body'])) {
            @file_put_contents($cacheFile, $res['body'], LOCK_EX);
            echo $res['body'];
            exit;
        }
    }

    http_response_code(502);
    echo json_encode(['error' => 'Upstream ADS-B providers unavailable', 'ac' => []]);
    exit;
}

// 2. ルート情報取得（adsbdb.com / 1時間ファイルキャッシュ）
if ($type === 'route') {
    $cs = preg_replace('/[^A-Z0-9]/', '', strtoupper((string)($_GET['cs'] ?? '')));
    if (strlen($cs) < 2 || strlen($cs) > 12) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid callsign']);
        exit;
    }

    $cacheFile = $cacheDir . "/ufb_route_{$cs}.json";
    if (file_exists($cacheFile) && (time() - @filemtime($cacheFile)) < ROUTE_CACHE_TTL) {
        $cached = @file_get_contents($cacheFile);
        if ($cached !== false && $cached !== '') {
            echo $cached;
            exit;
        }
    }

    $notFoundFile = $cacheDir . "/ufb_route_404_{$cs}.json";
    if (file_exists($notFoundFile) && (time() - @filemtime($notFoundFile)) < ROUTE_NOT_FOUND_TTL) {
        http_response_code(404);
        echo json_encode(['error' => 'Not found']);
        exit;
    }

    $res = fetch_url("https://api.adsbdb.com/v0/callsign/{$cs}", 3);
    if ($res['code'] === 200 && is_string($res['body']) && is_valid_json($res['body'])) {
        @file_put_contents($cacheFile, $res['body'], LOCK_EX);
        echo $res['body'];
    } elseif ($res['code'] === 404) {
        @file_put_contents($notFoundFile, '{"error":"Not found"}', LOCK_EX);
        http_response_code(404);
        echo json_encode(['error' => 'Not found']);
    } else {
        // タイムアウト・5xx・429等は404にせず502を返し、クライアント側で再試行できるようにする
        http_response_code(502);
        echo json_encode(['error' => 'Upstream route provider unavailable']);
    }
    exit;
}

http_response_code(400);
echo json_encode(['error' => 'Unknown type']);