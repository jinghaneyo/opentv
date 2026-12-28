# OpenTV 개발 문서

개발자와 제작자는 [제품 명세](PRODUCT_SPEC.md), [소스 흐름도](20261224/opentv-flow.html), [프로젝트 실행 안내](../README.md)를 통해 기존 구조를 확인할 수 있다.

## 서버 켜고 끄기

Git Bash에서 `bash service.sh {start|stop|status|restart}`를 실행한다. 접근 URL은 `http://127.0.0.1:41730`, 기록은 `.service.log`에 남는다. 화면 소스를 바꿨으면 `npm run build`를 먼저 실행한다.

## 한국어 화면

설정 → 일반 → 언어에서 한국어를 고르면 화면이 한 번 새로 열리면서 번역표가 적용된다. 번역은 대부분 `web/src/i18n/ko-text.json`에 `"원문": "한국어"` 형태로 모여 있고, 원문의 `{0}`, `{1}`은 값이 들어가는 자리이므로 그대로 둔다. 모델 사용 불가·대체 모델 안내만 `shared/compatible-edit.json`, `shared/compatible-failure.json`, `shared/model-advice.json`의 `ko-KR` 칸에 있다. 빌드할 때 `web/ko-plugin.ts`가 화면 문장을 번역표와 연결하므로 화면 파일은 고치지 않는다. 표에 없는 문장은 원문(영어)으로 나온다. 번역을 고친 뒤에는 `npm run build`를 실행한다.

## 이 PC에서 그림과 영상 만들기

이 PC의 그래픽카드로 요금 없이 그림(Z-Image Turbo, FLUX.2 klein 4B)과 영상(Wan 2.2)을 만든다. 세 모델 모두 Apache-2.0이다.

1. 캔버스에 이미지 노드를 만들어 장면을 한국어로 적고 **모델 → Z-Image Turbo · 이 PC (무료)** 를 고른다.
2. 이미지 노드를 동영상 노드에 연결하고 움직임을 적은 뒤 **모델 → Wan 2.2 · 이 PC (무료)** 를 고른다. 끝 그림도 연결하면 그 그림에서 끝난다.
3. **모두 실행**을 누르면 그림을 그린 뒤 영상을 만든다. 예: [시작 그림](20261228/local-cliff-start.png) → [3초 영상](20261228/local-cliff-3s.mp4).

### 여러 장면에서 같은 인물 유지하기

1. 이미지 노드에 인물만 **흰 배경**으로 그린다(Z-Image Turbo). 참고 그림의 배경도 새 그림에 따라오므로 배경이 있는 그림은 피한다.
2. 장면마다 이미지 노드를 만들어 인물 노드를 연결하고, 방식을 **이미지 편집**으로 바꾼다. 모델은 **FLUX.2 klein · 이 PC (무료)** 로 자동으로 바뀐다. 바꾸지 않고 생성하면 **실행 전 확인** 창에서 고를 수 있다.
3. 지시문에는 "참고 그림의 여성이 …, 같은 얼굴과 머리, 같은 옷"처럼 누구인지와 새 장면을 함께 적는다. 예: [인물 → 장면 둘 → 영상 끝 장면](20261228/local-same-person.jpg).

- 참고 그림은 네 장까지다. 여덟 장은 메모리가 모자라 실패한다. 한 장이면 약 25~30초, 두 장이면 약 45초, 네 장이면 약 55초 걸린다.
- 옷과 머리 모양은 잘 이어지지만 그림체나 옷 색은 조금씩 달라질 수 있다. 글로만 그릴 때는 klein이 더 자주 틀리므로 Z-Image를 쓴다.

### 크기, 시간, 설정

- 그림은 1280×720(16:9)·720×1280(9:16)·960×960(1:1)·1088×816(4:3)·816×1088(3:4)이고 약 30~40초 걸린다. Z-Image는 글로만 그리고 지시 일부(머리 색, 그림체 등)를 놓칠 때가 있다. 그림 속 글자는 틀리게 나온다.
- 영상은 3·4·5초, 640×352(16:9)·352×640(9:16)·464×464(1:1), 초당 16장이고 소리는 없다. 시작 그림이 꼭 필요하다. 8GB 그래픽카드(RTX 4060 Laptop)에서 3초에 약 3분~4분 30초, 5초에 약 4분 20초 걸린다. 832×480은 메모리가 모자라 실패한다.
- 메모리가 한 작업 분량이라 그림과 영상을 통틀어 하나씩 차례로 만든다.
- 실행 파일과 모델 파일은 이 저장소에 없다. 위치는 제공업체 `local-wan`의 메모(`notes`)에 `engine=sd-cpp; sdCli=…; wanLow=…; wanHigh=…; wanVae=…; wanT5=…; zImage=…; zLlm=…; zVae=…; klein=…; kleinVae=…` 형식으로 적는다. 파일을 옮기거나 지우면 `Local model files are missing`과 함께 없는 항목 이름이 나오므로 메모의 경로를 고친다.
- 등록과 수정은 `POST /api/providers`(`id: local-wan`, `kind: local-video`, `baseUrl: sdcpp://local`), 상태 확인은 설정 → 모델 제공업체 → 이 PC → **테스트**로 한다.
- 실행 코드는 `server/providers/sd-cpp.ts`, 시험은 `node --experimental-strip-types --test tests/sd-cpp.test.ts`이다.

## 액션 제작

- [잔광 · 60초 연출실](20261225/action-screen.html)에서 20컷 셀 애니메이션과 C03 참조 이미지 적용 시험을 비교한다. [제작 방법](20261225/action-pilot.md)에서 캐릭터·모델 선택, ZIP으로 인계하는 방법과 검증 범위를 확인한다.

- [C03 두 가지 제어 방식 비교](20261224/action-c03-review.html) · [로컬 및 대여 GPU용 제작 안내](20261224/action-vace.md) · [실제 C03 입력 ZIP](20261224/action-c03-input.zip)
- 테이크 선택은 `node --experimental-strip-types --test tests/action-takes.test.ts`, 합성은 `python -B tests/action_assemble_test.py`로 검증한다.

- [제품 요구사항](20261224/action-studio-prd.md)과 [60초 콘티·비용 계산기](20261224/action-studio-mvp.html)는 목표 범위와 모델 선택 기준을 설명한다.
- [60초 안무 검토본](20261224/opentv-action-60s.webm)과 [기술 설계 및 모델 연결 안내](20261224/action-studio-technical.md)에서 20컷 구성과 로컬·유료 제작 방법을 확인할 수 있다. 검토본 영상은 발 고정을 넣기 전의 동작이다.
- [발 고정을 적용한 60초 영상](20261228/action-60s.mp4)은 새 10초 액션을 60초로 확장하고 **셀 애니메이션 → 720p 검토본 저장**으로 뽑아 H.264로 바꾼 것이다(1280×720, 24fps, 1,440프레임, 무음).
- 캔버스에서 3D 연출 노드의 작업대를 열고 **10초 액션**을 선택한다. 첫 두 배우를 사용한다. 브라우저에 WebGL 2가 필요하고 WebM 내보내기에는 WebCodecs VP8 인코더가 필요하다. 추가 API 키나 GPU 대여 설정은 필요 없다.
- 루트에서 `npm ci --include=optional` 후 `node --experimental-strip-types --test tests/stage-action.test.ts tests/action-production.test.ts tests/action-local.test.ts tests/action-direct.test.ts`로 모션·저장·모델 선택·모의 생성·로컬 직접 전송을 검증한다.
- 화면부터 60초 합성까지 이어지는 흐름은 `npm run build` 후 `node --experimental-strip-types --test tests/action-studio.e2e.ts`로 검증한다(약 3분, 평소 시험 명령에서는 빠진다). 흐름과 기대값은 [E2E 시나리오](20261226/E2E-시나리오.md)에 있다.
