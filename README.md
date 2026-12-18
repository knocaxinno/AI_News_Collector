# AI News Collector

- **수집 시각:** 매일 01:00 KST (`.github/workflows/collect.yml`의 UTC cron에서 변경)
- **수집 기간:** 전날 00:00 이상 ~ 당일 00:00 미만 KST에 **게시된** 자료 (`config/settings.json`의 `window_start`, `window_end`에서 변경). 게시일을 확인할 수 없는 자료는 저장하지 않는다.
- **수동 수집:** [사이트](https://knocaxinno.github.io/AI_News_Collector/)에서 날짜를 고른 뒤 [GitHub Actions](https://github.com/knocaxinno/AI_News_Collector/actions/workflows/collect.yml)의 `Run workflow`에 `date`를 입력한다. `source`를 함께 입력하면 해당 경로를 강제로 갱신한다. 또는 `node src/cli.mjs collect --date YYYY-MM-DD`. 같은 기간의 정상 완료 경로는 건너뛰고, 실패·부분 수집·신규 경로만 다시 수집한다. 정상 수집 결과가 0건일 수도 있다.
- **저장 위치:** `data/YYYY-MM-DD/`의 `items.json`, `source_health.json`, `manifest.json`. 현재 날짜별 데이터가 50 MiB의 90%를 넘으면 오래된 날짜 폴더부터 지워 80% 이하로 내린다. Git 기록은 별도이므로 저장소 전체 사용량까지 이 방식으로 줄어들지는 않는다.

## 수집 경로

`config/sources.json`에서 출처를 추가·수정한다. 활성 출처는 아래 방식으로 수집하며, 비활성 출처도 파일에 사유와 시작 URL을 등록해 두었다.

| ID | 출처 | 방식·위치 |
|---|---|---|
| P01 | 국가인공지능전략위원회 | 공식 보도자료 목록 API 페이지 조회 → 상세 HTML, 양쪽 게시일 대조 |
| P02 | 정책브리핑 | 보도자료 HTML 목록의 날짜 위치를 탐색해 대상 날짜 페이지부터 조회 → 상세 페이지 |
| P03a / P03b | 과기정통부 / 행안부 | 과기정통부 보도자료 HTML 목록을 게시 시작일 기준으로 페이지 조회 → 상세·MD 첨부; 행안부 보도자료 HTML 목록을 날짜별로 페이지 조회 → 상세 |
| P04a / P04b | 개인정보위 / 국가법령정보센터 | 개인정보위 보도자료 HTML 목록을 날짜별로 페이지 조회 → 상세; 법령센터 공식 최근 공포법령 목록을 공포일 기준으로 페이지 조회 → 법령 상세 링크 |
| P05a / P05b / P05c / P05d | 산업통상부 / NIA / NIPA / IRIS | 산업부 목록을 대상 날짜까지 페이지 조회 → 상세; NIA·NIPA 공식 목록 → 상세; IRIS 공식 사업공고 JSON API의 공고 상태별·날짜별 페이지 → 상세 공고일자 확인 |
| E01 | 한국석유공사 | 공식 보도자료 HTML 목록 → 상세의 등록일 확인 |
| M01a / M01b | OpenAI API / ChatGPT | 공식 변경 기록 HTML의 날짜별 항목 |
| M02 / M03 | Claude Platform / Gemini API | 공식 변경 기록 HTML의 날짜별 항목 |
| M04a / M04b / M04c | Microsoft 365 / AWS / Google Cloud | Microsoft 로드맵 공식 JSON API의 UTC 생성시각으로 신규 AI 항목 확인; AWS What's New 공식 사이트의 공개 JSON 목록을 게시일 기준으로 페이지 조회; Vertex AI 공식 RSS |
| M05a / M05b / M05c | Hugging Face / NAVER Cloud / LG AI Research | 지정 개발사 모델 API의 생성일·라이선스; NAVER Cloud 공개 공지를 날짜별로 페이지 조회; LG AI Research 공식 뉴스 API |
| S01 / S01b / S02 / S03a / S03b | KISA 보안공지·보고서 / CISA KEV / GitHub Advisories / MSRC | KISA 보안공지 HTML 목록의 게시일별 페이지 조회·보고서 RSS; CISA 공식 JSON; GitHub 공개 Advisory API의 게시일 범위·커서 페이지 조회; MSRC 공식 RSS의 최초 공개 버전·게시시각 |
| K01 / K02a / K02b / K02c | AI타임스 / 전자신문 / ZDNET Korea / 연합뉴스 | 공식 사이트 시작점 등록. 회사용 뉴스 DB 이용허락 미확보 또는 이용 제한으로 비활성 |
| G01a / G01b / G01c | Reuters / TechCrunch / The Verge | Reuters 미검증; TechCrunch AI RSS를 이전 날짜까지 페이지 조회; The Verge AI 월별 보관 목록을 대상 날짜까지 페이지 조회 |
| G02a / G02b / G02c | MIT Technology Review / IEA / OECD.AI | MIT 이용조건·IEA 자동 접속 제한 확인 중; OECD.AI 공식 간행물 HTML 목록 |
