# Markdown 형식 확인

## 표

| 왼쪽 | 가운데 | 오른쪽 |
| :--- | :---: | ---: |
| **강조** | `a\|b` | 1,234 |
| 여러 줄<br>내용 | [참조][ref] | 42 |

### 목록과 인용

- 첫 항목
  1. 중첩 번호
     - 세 번째 깊이
- [x] 완료한 작업
- [ ] 남은 작업

3. 세 번째부터 시작
4. 네 번째 항목

> 인용 안의 **강조**
>
> > 중첩 인용

#### 인라인 형식

***굵게와 기울임***, ~~취소선~~, `**literal** [link](https://example.com)`

일반 문장의 줄바꿈은
같은 문단입니다. 두 칸 뒤에는 강제 줄바꿈입니다.  
다음 줄입니다.

https://example.com · <hello@example.com> · [참조][ref] · 각주[^note]

![Example diagram](https://example.com/image.png "Image title")

H<sub>2</sub>O와 x<sup>2</sup>, <kbd>Ctrl</kbd> + <kbd>C</kbd>

<details>
<summary>상세 설명</summary>

접힌 영역의 **Markdown**도 읽을 수 있습니다.

</details>

---

##### 코드와 수식

```javascript
const answer = 42;
console.log("<div>" + answer);
```

인라인 $E = mc^2$ 및 \(a^2 + b^2 = c^2\).

$$
\frac{1}{2} + \sum_{i=1}^{n} i
$$

\[
\begin{pmatrix}a & b \\ c & d\end{pmatrix}
\]

```math
\sqrt{x^2 + y^2}
```

###### 다이어그램

```mermaid
flowchart LR
    A[질문] --> B[Markdown 해석]
    B --> C[답변 표시]
```

[^note]: 각주 내용과 **강조**.

[ref]: https://example.com/reference "참조 제목"
