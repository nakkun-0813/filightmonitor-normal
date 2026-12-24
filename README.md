# ✈️ Universal Flight Board

自宅や現在地の上空を通過・離着陸する航空機を、空港のフライトインフォメーションボード（反転フラップ式案内表示機風）＋リアルタイムターミナルレーダーで可視化する Web ダッシュボードです。

---

## 🌟 主な機能

- **🗾 日本全国の主要・地方・離島空港を自動判定**  
  入力した座標（または GPS）から最寄りの空港を即座に計算し、その空港の発着便と上空通過便を判別して表示します。
- **📟 反転フラップ（ソラリーボード）風 UI**  
  空港の発着案内板を再現したパタパタ動くアニメーションボード。便名、航空会社コード、飛行ルート、機種、高度、対地速度、方角を一覧表示。
- **📡 ターミナルレーダー表示**  
  観測地点（中心）から半径 15 海里（約 27.8 km）以内の空域をスキャン。背景地図と縮尺を同期し、自機位置を起点とした方位・距離・機首方向をリアルタイムにプロット。
- **⛅ ピンポイント気象情報連携**  
  Open-Meteo API と連携し、観測地点の現在気温・天候・湿度・風向・風速をリアルタイム表示。
- **📍 ダッシュボード上からの座標ワープ**  
  画面上部の入力欄から緯度・経度を直接書き換えるだけで、どこでも観測地をシームレスに切り替え可能。
- **🎯 Sticky 追跡ロジック**  
  ADS-B の一時的な信号瞬断や方角境界の跨ぎによる機体のチラつき・消失を防止し、安定したモニタリングを維持します（通信途絶中は `[HOLD]` と表示）。

---

## 📂 ディレクトリ構成

```text
filightmonitor-normal/
├── constants.py             # 空港マスタ、航空会社、機種、WMO天気コード定義（Python版）
├── engine.py                # 幾何計算、気象・ADS-B取得、機体追跡エンジン（Python版）
├── main.py                  # ローカル実行用 FastAPI サーバー（proxy.php互換API付き）
├── Procfile                 # PaaS デプロイ用起動コマンド
├── requirements.txt         # Python 依存ライブラリ一覧
├── templates/               # 静的・PHP ホスティング（さくらレンタルサーバー等）へデプロイされる一式
│   ├── index.html           # 初期座標設定画面
│   ├── board.html           # フライトボード＆レーダー画面
│   ├── flight-engine.js     # ブラウザ完結型コアエンジン
│   └── proxy.php            # ADS-B / ルート情報キャッシュ付きプロキシ
├── tests/                   # 自動テスト（Python / Node.js / PHP）
├── .github/workflows/
│   └── deploy.yml           # Lint・テスト＆さくらサーバーへの FTPS 自動デプロイ
└── README.md
```

---

## 🚀 クイックスタート

### 方法 A: ローカルで FastAPI サーバーとして起動

#### 1. 必要要件
- Python 3.9 以上

#### 2. リポジトリのクローン
```bash
git clone https://github.com/nakkun-0813/filightmonitor-normal.git
cd filightmonitor-normal
```

#### 3. 仮想環境の作成とライブラリのインストール

Windows (PowerShell):
```powershell
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

macOS / Linux:
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

#### 4. サーバーの起動
```bash
python main.py
```

#### 5. ブラウザでアクセス
- 初期設定画面: `http://localhost:8001/`
- ボード直通（例: 伊丹周辺）: `http://localhost:8001/board.html?lat=34.7855&lon=135.4382`

### 方法 B: PHP 対応レンタルサーバーへデプロイ

`templates/` 配下（`index.html`, `board.html`, `flight-engine.js`, `proxy.php`）をそのまま公開ディレクトリへ配置するだけで動作します。  
`main` ブランチへの push 時は `.github/workflows/deploy.yml` によりテスト通過後、自動で FTPS デプロイされます。

---

## 🧪 テストの実行

```bash
# PHP 構文チェック
php -l templates/proxy.php

# JS 構文チェック & ユニットテスト
node --check templates/flight-engine.js
node --test tests/flight-engine.test.mjs

# Python ユニットテスト
python3 -m unittest discover -s tests -p "test_*.py" -v
```

---

## 📡 データソース・利用サービスについて

本ツールは以下の公開データ・サービスおよび OSS ライブラリを活用しています。

- **航空機位置情報（ADS-B）**: opendata.adsb.fi / adsb.lol / airplanes.live 等の公開 ADS-B データフィード  
  ※受信状況や通信環境により位置・航路・高度に遅延や欠損が生じる場合があります。運航や安全判断には利用しないでください。
- **ルート情報**: adsbdb.com
- **気象情報**: Open-Meteo（Weather data by Open-Meteo.com / CC BY 4.0）
- **背景地図タイル**: Esri ArcGIS World Dark Gray Base（Sources: Esri, HERE, Garmin, © OpenStreetMap contributors, and the GIS user community）
- **地図ライブラリ**: Leaflet.js

---

## 📄 ライセンス

MIT License