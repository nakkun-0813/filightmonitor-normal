<?php
header('Content-Type: application/json; charset=utf-8');

function fetch_url($url, $timeout = 4) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_FOLLOWLOCATION => true,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_USERAGENT => 'UniversalFlightBoard/1.0',
    ]);
    $body = curl_exec($ch);
    $code = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return ($code === 200 && $body !== false) ? $body : null;
}

$type = $_GET['type'] ?? 'flights';

// 1. 航空機データ取得（airplanes.live → 失敗時は adsb.lol）
if ($type === 'flights') {
    $lat = filter_input(INPUT_GET, 'lat', FILTER_VALIDATE_FLOAT);
    $lon = filter_input(INPUT_GET, 'lon', FILTER_VALIDATE_FLOAT);
    $radius = filter_input(INPUT_GET, 'radius', FILTER_VALIDATE_INT) ?: 15;

    if ($lat === false || $lon === false || $lat < -90 || $lat > 90 || $lon < -180 || $lon > 180) {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid coordinates']);
        exit;
    }

    $latStr = number_format($lat, 4, '.', '');
    $lonStr = number_format($lon, 4, '.', '');

    $urls = [
        "https://api.airplanes.live/v2/point/{$latStr}/{$lonStr}/{$radius}",
        "https://api.adsb.lol/v2/point/{$latStr}/{$lonStr}/{$radius}",
    ];

    foreach ($urls as $url) {
        $res = fetch_url($url, 4);
        if ($res !== null) {
            echo $res;
            exit;
        }
    }

    http_response_code(502);
    echo json_encode(['ac' => []]);
    exit;
}

// 2. ルート情報取得（adsbdb.com）
if ($type === 'route') {
    $cs = preg_replace('/[^A-Z0-9]/', '', strtoupper($_GET['cs'] ?? ''));
    if ($cs === '') {
        http_response_code(400);
        echo json_encode(['error' => 'Invalid callsign']);
        exit;
    }
    $res = fetch_url("https://api.adsbdb.com/v0/callsign/{$cs}", 2);
    if ($res !== null) {
        echo $res;
    } else {
        http_response_code(404);
        echo json_encode(['error' => 'Not found']);
    }
    exit;
}

http_response_code(400);
echo json_encode(['error' => 'Unknown type']);