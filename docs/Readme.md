# OpenTV 개발 문서

개발자와 제작자는 [제품 명세](PRODUCT_SPEC.md), [소스 흐름도](20261224/opentv-flow.html), [프로젝트 실행 안내](../README.md)를 통해 기존 구조를 확인할 수 있다.

## 액션 제작

- [잔광 · 60초 연출실](20261225/action-screen.html)에서 20컷 셀 애니메이션과 C03 참조 이미지 적용 시험을 비교한다. [제작 방법](20261225/action-pilot.md)에서 캐릭터·모델 선택, ZIP으로 인계하는 방법과 검증 범위를 확인한다.

- [C03 두 가지 제어 방식 비교](20261224/action-c03-review.html) · [로컬 및 대여 GPU용 제작 안내](20261224/action-vace.md) · [실제 C03 입력 ZIP](20261224/action-c03-input.zip)
- 테이크 선택은 `node --experimental-strip-types --test tests/action-takes.test.ts`, 합성은 `python -B tests/action_assemble_test.py`로 검증한다.

- [제품 요구사항](20261224/action-studio-prd.md)과 [60초 콘티·비용 계산기](20261224/action-studio-mvp.html)는 목표 범위와 모델 선택 기준을 설명한다.
- [60초 안무 검토본](20261224/opentv-action-60s.webm)과 [기술 설계 및 모델 연결 안내](20261224/action-studio-technical.md)에서 20컷 구성과 로컬·유료 제작 방법을 확인할 수 있다. 검토본 영상은 발 고정을 넣기 전의 동작이다.
- 캔버스에서 3D 연출 노드의 작업대를 열고 **10초 액션**을 선택한다. 첫 두 배우를 사용한다. 브라우저에 WebGL 2가 필요하고 WebM 내보내기에는 WebCodecs VP8 인코더가 필요하다. 추가 API 키나 GPU 대여 설정은 필요 없다.
- 루트에서 `npm ci --include=optional` 후 `node --experimental-strip-types --test tests/stage-action.test.ts tests/action-production.test.ts tests/action-local.test.ts tests/action-direct.test.ts`로 모션·저장·모델 선택·모의 생성·로컬 직접 전송을 검증한다.
- 화면부터 60초 합성까지 이어지는 흐름은 `npm run build` 후 `node --experimental-strip-types --test tests/action-studio.e2e.ts`로 검증한다(약 3분, 평소 시험 명령에서는 빠진다). 흐름과 기대값은 [E2E 시나리오](20261226/E2E-시나리오.md)에 있다.
