# バージョンタグの確認と復旧

`Cargo.toml` の rikaito の版を変更したときは、**その版を導入した main のコミット**に `v<version>` を付ける。後続の文書修正や内部整理で版を変えない場合、新しいタグは不要。既存タグは移動・削除・上書きしない。

## 検出

main への push の **CI** が成功すると、別の **Version tags** ワークフローが検査する。対象は CI が通った SHA までの第一親履歴で、このリポジトリの最初の公開版以降に版が変わった各コミット。最新だけでなく、途中の版の付け忘れも検出する。各版で `Cargo.lock` の rikaito の版と `origin` が公開するタグの参照先を照合する。注釈付きタグは参照先のコミットで比べる。検査は読み取り専用であり、タグも GitHub Release も作らない。

ローカルでは Git と Python 3.11 以上を使い、履歴を省略せずに取得した検査対象の main で実行する。ローカルだけのタグは公開済みとみなさない。

```sh
python .github/check_version_tags.py
```

## 復旧

1. `missing` の行からタグ名と期待 SHA を読む。`wrong`（参照先が違う）や `Cargo.lock mismatch` があれば作業を止め、版変更と履歴を調査する。既存タグの付け替えでは直さない。
2. `git fetch --no-tags origin main` で更新し、`git log --first-parent origin/main -- Cargo.toml` と `git show VERSION_COMMIT_SHA -- Cargo.toml Cargo.lock` で版変更を確認する。その SHA の main push の CI 成功を確認し、`git ls-remote --tags origin refs/tags/v0.x.y` でまだ未公開か確認する。公開済みなら検査を再実行し、一致すれば何もしない。
3. 確認済みの欠落だけを追加する。次は書式例。タグ名と SHA は検査結果の値に置き換える。先頭に `+` を付けず、force は使わない。

   ```sh
   git push --no-follow-tags origin VERSION_COMMIT_SHA:refs/tags/v0.x.y
   ```

4. **Version tags** の失敗ジョブを再実行する。タグの push 自体では main の CI は動かない。必要なら別ディレクトリで `git clone --branch v0.x.y --single-branch <REPOSITORY_URL>` し、リポジトリのルートで `cargo run --locked -- --version` と `cargo test --locked --test cli_lifecycle cli_version_matches_mcp_initialize_without_starting_a_server` を実行する。

検査自体のテストは `python tests/test_version_tags.py`。一時リポジトリだけで正常・欠落・誤参照・復旧・再実行・ロックファイル不一致を確認する。


新しい履歴から公開するときは、最初のコミットに現在の版を含め、そのコミットの CI を確認後、新しいリポジトリで同じ版のタグを作る。以前の非公開リポジトリのタグは移動・コピーしない。
