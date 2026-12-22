# 열차 운행 정보 - 웹 버전

아이폰 Safari에서도 사용할 수 있도록 기존 TrainInfo Android 앱의 조회 흐름을 웹으로 옮긴 프로젝트입니다.

## 포함된 기능

- 열차 번호와 운행 날짜 입력
- 원본 코드가 사용하던 코레일 열차 시간표 요청 주소로 조회
- 열차 종류, 정차역, 도착/출발 시각, 도착 지연 분 표시
- 모바일/아이폰 화면 대응
- 라이트/다크 테마
- HTTPS 환경에서 웹앱 셸 캐시 및 홈 화면 설치 지원

## 실행 방법

Node.js 20 이상이 필요합니다.

```bash
npm start
```

브라우저에서 `http://localhost:3000`을 엽니다.

## 아이폰에서 사용하기

1. 이 프로젝트를 HTTPS가 제공되는 Node.js 호스팅(Render 등)에 배포합니다.
2. 생성된 HTTPS 주소를 iPhone Safari에서 엽니다.
3. 공유 버튼을 누르고 **홈 화면에 추가**를 선택합니다.

일반 웹사이트이므로 APK나 App Store 설치가 필요하지 않습니다.

## Render 배포 예시

1. 프로젝트 전체를 GitHub 저장소에 올립니다.
2. Render에서 새 Web Service를 만들고 저장소를 연결합니다.
3. Runtime은 Node, Build Command는 `npm install`, Start Command는 `npm start`로 설정합니다.
4. 배포 완료 후 생성된 HTTPS 주소를 Safari에서 엽니다.

`render.yaml`을 이용한 Blueprint 배포도 가능합니다.

## 데이터 요청 구조

브라우저는 같은 사이트의 `/api/search`에 요청하고, Node 서버가 원본 코드의 다음 주소에 다시 요청합니다.

`https://www.korail.com/classes/com.korail.mobile.trainsInfo.TrainSchedule`

이 구조는 브라우저의 CORS 제한을 피하기 위한 서버 프록시입니다. 단, 해당 주소는 원본 앱에서 사용하던 조회 경로이며 공개·공식 API 사용을 보장하는 문서가 아닙니다. 코레일 측에서 요청 형식이나 접근을 변경하면 서버 코드를 조정해야 할 수 있습니다.

## 확인이 필요한 사항

이 실행 환경에서는 외부 DNS/네트워크 접근이 제한되어 실제 코레일 서버 응답까지 연동 테스트하지 못했습니다. 정적 웹 화면과 서버 코드의 문법 및 기본 요청 검증은 별도로 확인할 수 있지만, 실제 열차 조회 성공은 배포 환경에서 테스트해야 합니다.

## 원본 프로젝트 및 라이선스

이 프로젝트는 사용자가 제공한 TrainInfo Android 소스의 조회 필드, 열차 코드, 코레일 요청 경로, 기능 구성을 바탕으로 웹 화면과 Node 서버로 재구성한 것입니다. 원본 소스의 저작권 표기를 유지하며 라이선스 고지는 `LICENSE-ORIGINAL.txt`에 포함했습니다. 원본 프로젝트에 명시된 라이선스는 Apache License 2.0입니다.
