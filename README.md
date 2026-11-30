# SQL 워크북

초보자를 위한 60회차 한국어 SQL 학습 앱입니다. 일반 수업은 10분, 종합 실습은 15분이며, 30회차와 60회차에 각각 중간·최종시험을 풉니다. 초대 계정마다 진도와 오답 복습 일정을 따로 저장하고, 수업·복습·시험은 마지막 문제와 답안 초안에서 이어갑니다.

## 학습 방식

필수 수업, 복습, 두 시험은 SQL 카드 배치와 결과 선택으로 풉니다. 카드는 실제 SQL 조각과 한글 설명을 함께 표시합니다. 조합한 SQL을 실행해 결과를 볼 수 있고, 필수 단계는 키보드로 SQL을 작성하지 않아도 완료할 수 있습니다. 직접 SQL을 작성하는 편집기는 선택 도전에서 열 수 있습니다.

수업과 복습에는 단계별 힌트가 있으며 시험 해설은 제출 후에 열립니다. 카드 배열도 다른 답안과 함께 저장되어 같은 계정으로 다시 접속하면 이어서 풀 수 있습니다.

학습 지도에서 30일 과정과 60일 과정을 전환할 수 있습니다. 새 학습자는 60일 과정에서 시작하며 기존 학습자는 마지막으로 선택한 과정에서 이어갑니다. 60일 과정을 처음 열 때 이전 수업의 완료 내용에 따라 추천 시작 회차를 선택할 수 있습니다. 두 과정의 시험 점수와 답안은 각 과정에 보관됩니다.

## 로컬 실행

Node.js 22 이상이 필요합니다. 비공개 자료 저장소를 이 프로젝트 옆에 `sql-workbook-private`으로 체크아웃한 상태에서 실행합니다.

```sh
mkdir -p .private
cp ../sql-workbook-private/course.json .private/course.json
npm ci
npm run validate:course
npm run check:types
npm run build
npm run db:local
npm run dev
```

`http://127.0.0.1:8787`에서 로컬 테스트 계정으로 접속합니다. `npm run dev`의 인증 우회는 로컬 주소에서만 활성화됩니다. `npm run validate:course`는 모든 SQL 해답을 각 데이터 세트에 실행하고, 서버 채점에 쓰는 결과를 `.private/expected.json`에 생성합니다.

```sh
npm test
WORKBOOK_TEST_URL=http://127.0.0.1:8787 npm test
npm run build:pages
```

마지막 명령은 `dist/pages`에 공개 입구만 만듭니다. 학습 앱이 배포된 뒤 `WORKBOOK_APP_URL`을 지정하면 입구에 학습 시작 버튼이 나타납니다.

## 비공개 운영 배포

1. `cream284/sql-workbook-private`을 **비공개** 저장소로 만들고 비공개 자료의 `course.json`을 커밋합니다. 이 저장소의 [배포 워크플로 템플릿](.github/templates/private-deploy.yml)을 비공개 저장소의 `.github/workflows/deploy.yml`에 복사합니다.
2. Cloudflare에 `sql-workbook` Worker와 `sql-workbook` D1 데이터베이스를 준비합니다. Cloudflare Zero Trust에서 Worker 운영 주소의 전체 트래픽을 Access로 보호합니다. 이메일 일회용 코드와 개별 이메일 허용 정책을 활성화하고 우회 정책을 제거합니다. 먼저 소유자 이메일을 등록합니다. [Cloudflare Workers Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
3. 비공개 저장소의 `production` 환경 변수에 `ACCESS_TEAM_DOMAIN`, `ACCESS_AUDIENCE`, `WORKBOOK_DB_ID`, `WORKBOOK_APP_URL`을 등록합니다. 같은 환경의 시크릿에 `CLOUDFLARE_ACCOUNT_ID`와 `CLOUDFLARE_API_TOKEN`을 등록합니다. 워크플로는 이 공개 저장소의 검토된 커밋 SHA를 입력받아 교재 검증, D1 마이그레이션, Worker 배포를 수행합니다.
4. 로그인하지 않은 방문자와 미초대 이메일이 차단되는지 확인합니다. 소유자 계정과 두 번째 허용 계정으로 로그인하여 진도·초안이 분리되고, 같은 계정은 다른 기기에서도 이어지는지 확인합니다. 초대를 제거할 때는 Access의 허용 목록과 해당 활성 세션을 함께 정리합니다.
5. 이 공개 저장소의 Pages 배포 소스를 **GitHub Actions**로 설정하고, 저장소 변수 `WORKBOOK_APP_URL`에 보호된 Worker 주소를 설정합니다. **Publish public entry** 워크플로를 실행합니다. 워크플로는 공개 입구의 HTML, CSS, `.nojekyll`만 배포합니다.

## 학습 데이터

활동 ID는 과정별 회차와 날짜별 복습을 가리킵니다. 교재·정답·채점 데이터 및 계정·초안·제출 기록은 공개 저장소에 커밋하지 않습니다. 사용자 SQL은 브라우저의 격리된 SQLite에서만 실행됩니다.

교재에 새 버전을 발행할 때는 기존 버전의 `course.json` 본문과 검증으로 생성한 `expected.json`을 새 교재의 `archives` 배열에 `{ "course": …, "expected": … }`로 담습니다. 이전 교재의 `archives`는 중첩시키지 않고 기존 배열 항목을 새 배열로 옮깁니다. 학습자의 완료 회차, 시험 점수, 복습 일정은 보존됩니다. 이미 열어서 저장한 활동은 시작한 교재 버전에서 이어가고, 새 활동은 현재 버전으로 시작합니다.
