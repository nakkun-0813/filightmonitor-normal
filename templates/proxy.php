<?php
header('Content-Type: application/json; charset=utf-8');

function fetch_url($url, $timeout = 4) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_USERAGENT => 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        CURLOPT_HTTPHEADER => ['Accept: application/json'],
    ]);
    $body = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err  = curl_error($ch);
    curl_close($ch);
    return ['code' => $code, 'body' => $body, 'error' => $err];
}

$type  = $_GET['type'] ?? 'flights';
$debug = isset($_GET['debug']);

// 1. 航空機データ取得（5秒ファイルキャッシュ＋3段階フォールバック）
if ($type === 'flights') {
    $lat = filter_input(INPUT_GET, 'lat', FILTER_VALIDATE_FLOAT);
    $lon = filter_input(INPUT_GET, 'lon', FILTER_VALIDATE_FLOAT);
    $radius = filter_input(INPUT_GET, 'radius', FILTER_VALIDATE_INT) ?: 15;

    if ($lat === false || $lon === false || $lat < -90 || $lat > 90 || $lon < -180 || $lon > 180) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid coordinates']);
        exit;
    }

    // 座標を小数点2桁（約1km単位）に丸めてキャッシュキー化（共有ヒット率向上）
    $cacheKey  = md5(round($lat, 2) . '_' . round($lon, 2) . '_' . $radius);
    $cacheFile = sys_get_temp_dir() . "/ufb_flights_{$cacheKey}.json";

    if (!$debug && file_exists($cacheFile) && (time() - filemtime($cacheFile)) < 5) {
        echo file_get_contents($cacheFile);
        exit;
    }

    $latStr = number_format($lat, 4, '.', '');
    $lonStr = number_format($lon, 4, '.', '');

    // opendata.adsb.fi を最優先に配置
    $urls = [
        "https://opendata.adsb.fi/api/v2/lat/{$latStr}/lon/{$lonStr}/dist/{$radius}",
        "https://api.adsb.lol/v2/point/{$latStr}/{$lonStr}/{$radius}",
        "https://api.airplanes.live/v2/point/{$latStr}/{$lonStr}/{$radius}",
    ];

    $debugLog = [];
    foreach ($urls as $url) {
        $res = fetch_url($url, 4);
        $debugLog[] = ['url' => $url, 'http_code' => $res['code'], 'error' => $res['error']];
        if ($res['code'] === 200 && $res['body'] !== false) {
            @file_put_contents($cacheFile, $res['body'], LOCK_EX);
            echo $debug ? json_encode(['ok' => true, 'used' => $url, 'log' => $debugLog]) : $res['body'];
            exit;
        }
    }

    http_response_code(502);
    echo json_encode($debug ? ['ok' => false, 'log' => $debugLog] : ['ac' => []]);
    exit;
}

// 2. ルート情報取得（adsbdb.com / 1時間ファイルキャッシュ）
if ($type === 'route') {
    $cs = preg_replace('/[^A-Z0-9]/', '', strtoupper($_GET['cs'] ?? ''));
    if ($cs === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid callsign']);
        exit;
    }

    $cacheFile = sys_get_temp_dir() . "/ufb_route_{$cs}.json";
    if (file_exists($cacheFile) && (time() - filemtime($cacheFile)) < 3600) {
        echo file_get_contents($cacheFile);
        exit;
    }

    $res = fetch_url("https://api.adsbdb.com/v0/callsign/{$cs}", 2);
    if ($res['code'] === 200 && $res['body'] !== false) {
        @file_put_contents($cacheFile, $res['body'], LOCK_EX);
        echo $res['body'];
    } else {
        http_response_code(404);
        echo json_encode(['error' => 'Not found']);
    }
    exit;
}

http_response_code(400);
echo json_encode(['error' => 'Unknown type']);