// 同一位博主在同一公司、同一岗位的连续轮次共用 series。

interviewRounds.push({
  "id": "oct-baidu-infra-1",
  "author": "十月海",
  "role": "AI Infra",
  "company": "百度",
  "series": "oct-baidu",
  "title": "一面",
  "order": 1,
  "keywords": [
    "PCP",
    "Ring Attention",
    "DCP + MTP",
    "长上下文"
  ],
  "sources": [
    {
      "label": "原帖 · 一面上篇",
      "url": "https://www.xiaohongshu.com/explore/6aec80e7000000001a0277b0"
    },
    {
      "label": "原帖 · 一面下篇",
      "url": "https://www.xiaohongshu.com/explore/6aec81e1000000001402871c"
    },
    {
      "label": "vLLM-Ascend 上下文并行设计",
      "url": "https://docs.vllm.ai/projects/ascend/en/main/developer_guide/Design_Documents/context_parallel.html"
    },
    {
      "label": "vLLM 多 token 验证的 DCP 边界讨论",
      "url": "https://github.com/vllm-project/vllm/issues/50391"
    },
    {
      "label": "Ring Attention 论文",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "SGLang 分块流水线设计",
      "url": "https://www.lmsys.org/blog/2026-01-15-chunked-pipeline/"
    },
    {
      "label": "GQA 论文",
      "url": "https://arxiv.org/abs/2305.13245"
    },
    {
      "label": "PagedAttention 论文",
      "url": "https://arxiv.org/abs/2309.06180"
    },
    {
      "label": "FlashAttention-4 论文",
      "url": "https://arxiv.org/abs/2603.05451"
    }
  ],
  "questions": [
    {
      "question": "PCP 和 TP 分别切什么？不开 PCP 能处理 256K 输入吗？",
      "answer": "PCP 将一次长 Prefill 的 query 位置分给多卡，每卡处理部分 token，再通过交换 KV 或合并局部 Attention 覆盖完整可见历史。TP 主要切层内矩阵和注意力头，同一位置的计算分布到多卡。\n\n能否处理 256K 先看模型上下文支持、KV 与临时工作区容量及后端限制。能放下也可能因首 token 太慢而需要 PCP。短输入时，额外通信和同步可能吃掉收益。"
    },
    {
      "question": "GQA 相比 MHA 节省多少开销？长输入还值得开 PCP 吗？",
      "answer": "相同 Q 头数和 head 维度下，把 32 个 KV 头改成 8 个，K/V 投影的输出、未复制的 KV 容量和按 KV 搬运的字节数约为原来的 1/4。32 个 Q 头仍各自算分数与加权和，稠密 Attention 主体的乘加量大体相同。\n\n长序列下 QKᵀ 与 PV 仍可能主导 TTFT。GQA 减少了交换 KV 的成本，反而可能扩大 PCP 的获益区间。固定设备预算比较不同 TP×PCP 组合。"
    },
    {
      "question": "100K 输入命中前 50K 前缀，剩下的 50K 怎么切给两张卡？",
      "answer": "先查块表取得可复用的 KV 和真实命中长度。按整块命中 50K 举例，只需为后 50K 产生新 Q/K/V。可把后缀分成四段，rank 0 拿首尾，rank 1 拿中间两段，平衡因果注意力的行长。全局位置从已有前缀之后开始，保留原始顺序映射。\n\n每个新 Q 都要看到整段历史和新后缀中不晚于自己的部分。命中省掉前缀自身的重复前向，后缀读这 50K 历史的成本仍在。"
    },
    {
      "question": "命中前缀的 KV 在每卡都存一份吗？能靠块表直接访问其他卡的显存吗？",
      "answer": "先看持久缓存的布局。以 vLLM-Ascend 文档描述的路径为例，DCP=1 时，各 PCP rank 可保留其 TP 本地 KV 头覆盖的完整序列。启用 DCP 后，按位置映射到不同 rank，只有拥有该位置的 rank 写 KV。\n\n块表负责把逻辑位置映射到物理块。远端字节仍要经通信、可用的对等访存路径或远端局部计算参与 Attention。统一索引本身不会把多张卡的 HBM 变成同速的本地显存。"
    },
    {
      "question": "命中前缀和新增后缀要分两次 All-Gather 吗？如何算 KV 通信量？",
      "answer": "次数由布局决定。前缀已在本地、只有新 KV 按位置分片时，可只收集新 KV。两段都分片时，可以合并发送，也能分段计算后用 LSE 合并。还要看实际是传 K/V、压缩表示，还是分块轮转。\n\n对常规 GQA，设某层需收集 T 个位置，H 为组内要处理的 KV 头数，D 为头维，b 为每元素字节，K、V 等宽。完整逻辑量 S=2×T×H×D×b。均分到 p 卡做 Ring All-Gather，每卡接收 (p−1)S/p 字节。两卡均分、两段都需收集时 T=100K，每卡接收 50K 个位置的 KV。仅收集后缀时分别是 50K 和 25K。"
    },
    {
      "question": "Ring Attention 为什么能边传边算？p 张卡究竟要算几轮？",
      "answer": "本地 Q 固定，先算本地 KV 块，同时发送当前块、接收下一块。每块只需维护逐行最大分数、指数和与加权值累加器，下一块到达时换到统一指数基准再合并。双缓冲和事件依赖保证接收完成后才读、发送完成后才覆盖。\n\n全覆盖的简单环有 p 个 KV 块计算轮次，其中 p−1 次跨卡交换。每卡接收量与同布局的 Ring All-Gather 同阶且可相同。收益来自减少暴露在关键路径上的等待和峰值工作区。因果裁剪、跳空块和复制布局会改变具体数据量。"
    },
    {
      "question": "PCP 增大后，怎么判断分块启动开销是否抵消 Ring 的收益？需要改底层算子吗？",
      "answer": "等长块的粗略模型为首块计算时间加 (p−1)×max(单块计算，单次通信)，再加不能重叠的启动、同步和合并开销。p 越大，块越小，计算时间可能短到盖不住链路延迟，同时小矩阵利用率下降。\n\n先测分块 kernel、链路和重叠时间线。若后端能返回局部输出与 LSE、支持全局位置对应的因果边界，可先在框架层编排。若只能返回最终归一化输出，往往要扩展算子接口或换后端。"
    },
    {
      "question": "两条 100K 输入分别命中 25K 和 75K，下一段 8K Chunk 耗时相同吗？如何动态切？",
      "answer": "假设全因果 Attention，历史长度 L、新增 q 个 query，要处理约 qL+q(q+1)/2 对位置。两条请求计算 8K 新 token 的线性层开销接近，75K 历史那条却要多扫约 8K×50K 对位置。\n\n把单条请求切成耗时接近的 micro-batch，有助于不同 PP stage 连续工作。以累计耗时曲线 F 为例，解 F(L+q)−F(L)≈目标时长，历史越长通常 q 越小。再做页对齐、最小块长和内存约束。跨请求负载均衡另由调度器处理。"
    },
    {
      "question": "PCP 和 DCP 的侧重点是什么？KV 为什么要交错存储？",
      "answer": "PCP 利用 Prefill 有大量 query 可分的特点来缩短首 token 延迟。DCP 把 Decode 要读取的长历史按位置分给组内各卡，减少每卡 KV 容量与读取量。\n\n假设每 g 个位置一组，位置 t 的拥有者可取 ⌊t/g⌋ mod p。每增长一段序列，各卡就轮流接收数据，任意前缀的长度差较小。g 还要兼顾页布局、连续访存和搬运效率。"
    },
    {
      "question": "DCP=4，MTP 提两个草稿，Target 验三个位置，Mask 如何生成？",
      "answer": "按全局因果边界生成本地可见长度。历史 H，验证行 j 从 0 起，第 j 行在 rank r 上能看到的 KV 数为全局区间 [0,H+j] 中归 r 的位置数。可以把长度作为元数据，也可以生成同形状、不同内容的掩码。\n\n例如 H=8、逐 token 交错，新增位置 8、9、10 分别归卡 0、1、2。三行的四卡可见长度依次是 [3,2,2,2]、[3,3,2,2]、[3,3,3,2]。卡 3 仍要贡献历史 KV。某行完全无可见项时，该分片合并权重应为 0，可用 LSE=−∞ 表示，防止全掩码产生 NaN。"
    },
    {
      "question": "DCP 每层都通信，为什么仍可能改善长上下文 Decode？",
      "answer": "典型路径在组内沿 head 维 All-Gather 当前 Q，KV 留在各卡。每卡返回局部输出和 LSE，按各自 softmax 分母占全局分母的比例重加权，再归约并把结果按头分回各卡。传输量主要随 query 数和头数变化，少读的 KV 则随历史长度增长。\n\n短历史容易受 collective 固定时延拖累。对照相同并发与上下文的 TPOT，再比较显存释放后在同一延迟预算下能承载的最大吞吐。"
    },
    {
      "question": "MLA 已经压缩 KV，为什么还要 DCP？32 张卡直接 DP32+EP32 是否更好？",
      "answer": "MLA 降低了每个位置的缓存字节数。共享的潜表示仍会随上下文线性增长，TP 下还可能重复存储，DCP 可以继续沿位置分片。DP 分不同请求，EP 分专家。单个长请求的 KV 若由一份副本独自负责，增大 DP 或 EP 仍可能留下容量瓶颈。\n\n先满足权重和单请求 KV 容量，再看 TPOT、并发与通信。短请求、高并发可优先增加副本。长请求、KV 压力高时试组内 DCP。可组合 DP、TP、DCP，具体进程数要按后端实际复用的 rank 组计算。"
    },
    {
      "question": "PagedAttention 与 FlashAttention 各优化什么？FA1 到 FA4 怎么演进？",
      "answer": "PagedAttention 用块表管理逻辑连续、物理离散的 KV，支持按需分配与共享。FlashAttention 用分块和在线 softmax 减少中间矩阵的 HBM 读写，能在读分页 KV 的 kernel 里同时使用。\n\nFA1 的核心是 IO 感知分块。FA2 加强序列维并行与 Warp 内分工，减少非矩阵运算。FA3 在 Hopper 上重叠异步搬运、矩阵乘与 softmax。FA4 面向 Blackwell 的算力与带宽增长差异，利用 TMEM、异步 MMA 和有条件的重缩放等手段缓解非矩阵瓶颈。"
    },
    {
      "question": "手撕无重复的最长序列时，先确认哪个条件？",
      "answer": "先问是否要求连续。最长无重复子串用滑动窗口，维护每个字符最近下标。扫描到位置 r 的字符 c 时，令 left=max(left,last[c]+1)，再记录 last[c]=r，用 r−left+1 更新最大长度。时间 O(n)，空间 O(不同字符数)。\n\n若允许跳过元素，且只要求每个字符最多出现一次，最长子序列的长度就是不同字符数。按首次出现顺序取一次即可构造出一个解。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-baidu-infra-2",
  "author": "十月海",
  "role": "AI Infra",
  "company": "百度",
  "series": "oct-baidu",
  "title": "二面",
  "order": 2,
  "keywords": [
    "长序列并行",
    "MTP",
    "FlashAttention",
    "CUDA"
  ],
  "sources": [
    {
      "label": "原帖 · 二面及作者置顶补充",
      "url": "https://www.xiaohongshu.com/explore/6b057337000000002b03ecbe"
    },
    {
      "label": "Ring Attention 论文",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "动态分块与流水线",
      "url": "https://www.lmsys.org/blog/2026-01-15-chunked-pipeline/"
    },
    {
      "label": "DeepSeek-V3 的 MTP",
      "url": "https://arxiv.org/abs/2412.19437"
    },
    {
      "label": "V3.2-Exp 索引器实现",
      "url": "https://github.com/deepseek-ai/DeepSeek-V3.2-Exp/blob/main/inference/model.py"
    },
    {
      "label": "DeepSeek-V4 注意力实现说明",
      "url": "https://huggingface.co/docs/transformers/model_doc/deepseek_v4"
    },
    {
      "label": "FlashAttention 论文",
      "url": "https://arxiv.org/abs/2205.14135"
    },
    {
      "label": "DistServe 论文",
      "url": "https://arxiv.org/abs/2401.09670"
    },
    {
      "label": "双批次重叠设计",
      "url": "https://docs.vllm.ai/en/stable/design/dbo/"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "PCP 原来的 All-Gather 在哪里发生？为什么 KV 还没传齐就能算 Attention？",
      "answer": "在按位置切分的 Prefill 中，一张卡的 Q 依赖其他卡产生的 K/V。典型全收集路径在层内投影后、Attention 前收集所需 K/V，可能合包一次，也可能分张量或缓存段执行多次。\n\nAttention 的每个 KV 块可以独立生成同一批 Q 的局部统计量。先算本地块，同时用另一组缓冲收下一块，最后合并局部状态。这样能用矩阵计算隐藏部分传输时延，并控制临时缓存峰值。"
    },
    {
      "question": "如何核验“TTFT 降低 40%”的归因？扩大 TP 后为什么有时仍能提速？",
      "answer": "对齐模型、并发、输入长度、缓存命中、卡数与互联，分别测排队、计算、通信和首 token 采样。若唯一变化是优化关键路径占比 f 的阶段，局部加速 s 倍，则总耗时降幅约为 f×(1−1/s)。只占 30% 的阶段无法单独解释 40% 的下降。\n\n扩大 TP 会缩短部分层的计算时间，也会新增 collective 和同步成本。对比 TP 相同的 All-Gather / Ring，再扫 TP，检查时间线上暴露的通信、重排及额外 kernel 启动，避免把拓扑收益都算给 Ring。"
    },
    {
      "question": "长序列因果 Attention 怎样切 token 才能平衡不同卡？",
      "answer": "因果掩码让末尾 Q 能看到的 K 比开头多。可把新序列等分为 2p 段，rank r 取第 r 段和第 2p−1−r 段。若 p=4，按 0 起算就是 (0,7)、(1,6)、(2,5)、(3,4)。各卡分到的可见位置总数接近。变长批、稀疏 Attention 还应按真实可见块数检查是否均衡。"
    },
    {
      "question": "Chunked Prefill 与 PP 如何组成 CPP？为什么同样大的后半段更慢？",
      "answer": "沿层把模型切成 stage，沿 token 把同一长输入切成多个有序 chunk。stage 0 处理下一块时，stage 1 可以处理上一块。各层按顺序追加自己的 KV。\n\n已有 L 个 token，再处理 q 个，稠密因果 Attention 的有效位置对约为 qL+q(q+1)/2。固定 q 时后面的块读更长历史，stage 之间出现等待。按历史长度估算耗时并逐步缩小 q，可让各块的节拍更接近。"
    },
    {
      "question": "怎么量化 Pipeline Bubble？空闲从 2 秒降到 200 毫秒能给整条请求省多少？",
      "answer": "先明确数字是某个 stage 的空闲时间、所有卡的空闲时间之和，还是关键路径上的等待。用同一批请求的 stage 时间线分离填充、排空、等待上游、P2P 和计算，按总可用卡时归一化得到空闲占比。\n\n两数差 1.8 秒，若来自多卡空闲的加总，可能在同一时间窗重叠。端到端收益应直接比较首 token 完成时刻和总耗时，并检查动态切块增加的调用开销。"
    },
    {
      "question": "什么时候选 PP、TP 或分块流水线？PP 如何影响 TTFT、TPOT 和尾延迟？",
      "answer": "单机高速互联上，TP 可用更多卡并行算同一层。跨较慢链路时，PP 把频繁的层内 collective 换成 stage 边界激活传输，单个 token 仍需串行通过各 stage。长 Prefill 可用多个 chunk 填流水线，直接目标通常是 TTFT。\n\nP/D 分离时可在 P 池独立调 CPP。混部时还要限制单轮 Prefill 预算，避免拖慢流式 Decode。对 P95/P99 要控制入队、长短请求混合、最慢 stage 和回压。只有实测满足 SLO 的流量范围才能作为容量承诺。"
    },
    {
      "question": "MTP 如何产生和验证草稿？为什么多算几个位置可能降低 TPOT？",
      "answer": "典型 MTP 模块用主模型隐藏状态和已选 token 的 embedding，逐步预测更远的位置。推理时可用作草稿器，主模型一次因果前向给候选路径上的各位置打分，接受连续有效前缀。贪心逐步匹配主模型 argmax，随机采样要用与提议分布匹配的校正规则。\n\n低并发时，多行能复用权重，一次验证的时间可能远低于多次单步解码。比较整轮耗时除以实际产出的 token 数。低接受率、大 batch、长 KV 或 MoE 激活更多专家时，额外验证可能得不偿失。"
    },
    {
      "question": "如何判断 GPU 卡在显存、带宽还是算力？据此怎么决定关掉 MTP？",
      "answer": "容量看可用 KV 块、峰值显存、抢占和重算。带宽看实际 DRAM 读写量和持续带宽占比。算力看关键 kernel 的 SM、Tensor Core 吞吐以及算术强度在 Roofline 上的位置。两者都低时再查 CPU 下发间隙、同步、通信和小矩阵。\n\n按并发和上下文分桶，对比关闭投机与不同草稿步数的 TPOT、输出吞吐、P99 和 SLO 内 goodput。若多轮测量都显示每 token 时间上升或好吞吐下降，就缩短草稿或停用。"
    },
    {
      "question": "FlashAttention 怎么切 Q/KV？Online Softmax 如何更新最大值和分母？",
      "answer": "每个 CTA 可负责一组 Q 行，分块读入 K/V，算出局部分数后立即累加到输出，省去把完整的 L×L 中间矩阵写回 HBM。对一行维护最大值 m、指数和 l、加权和 u。\n\n新块分数为 s，令 m′=max(m,max s)，a=exp(m−m′)。更新 l′=a·l+Σexp(s−m′)，u′=a·u+Σexp(s−m′)V，最终输出 u/l。全掩码块跳过。若按 KV 并行切，还要按同一公式跨分片合并。"
    },
    {
      "question": "DeepSeek-V3.2 的稀疏 Attention 和 V4 的滑窗、C4/C128 有何区别？压缩能解决重复生成吗？",
      "answer": "V3.2 的 DSA 用轻量索引器对历史位置打分，再对选中的 top-k KV 做核心注意力。面试里的 SFA 若指 Sparse Flash Attention，讨论的是执行稀疏分数与聚合的算子路径。\n\nV4 的 CSA 把历史约按 4 倍压缩，再用索引器挑压缩块。HCA 用约 128 倍压缩并在压缩后的历史上做稠密注意力，两者都保留近期滑窗。目的在于降低长上下文访问成本。乱码或重复需另查分词与模板、采样、位置编码、KV 地址和数值一致性。"
    },
    {
      "question": "Prefix Cache 如何命中？什么业务能受益？",
      "answer": "把完整 token 块连同父块哈希和必要的模型、适配器等上下文标识构成缓存键，按前缀连续匹配并复用 KV。同一系统提示词、多轮对话和反复查询同一长文档都可能降低 TTFT。随机内容放在开头会提前打断连续命中。命中后的新 Q 仍需读取可见历史。"
    },
    {
      "question": "Chunked Prefill 已能混批，为什么还需要 PD 分离？两侧并行怎么选？",
      "answer": "分块混批能给 Decode 留出调度机会，但两阶段仍争用同一组 GPU 的算力、带宽和 KV 容量。P/D 分离后，可按 TTFT 独立扩 Prefill 算力，按 TPOT 和 KV 容量配置 Decode。代价是跨池 KV 传输和独立队列。\n\n长输入可在 P 侧对比 TP、PCP 与 PP。D 侧按单请求延迟先选副本内 TP 和 DCP，再按并发加 DP。以相同资源下同时满足两项 SLO 的 goodput 判断拆分是否值得。"
    },
    {
      "question": "TBO 如何把两个 Batch 重叠起来？它与 DP 的并行粒度有什么区别？",
      "answer": "Two-Batch Overlap 将工作拆成两个可以交错调度的 micro-batch，利用一批的专家分发或回收通信窗口，执行另一批可独立推进的计算，用事件或显式依赖保证消费顺序。DP 给不同请求分配不同模型副本。两者可组合，TBO 还要扣掉子批变小、额外缓冲和同步的代价。"
    },
    {
      "question": "CPU 怎么提交 CUDA Kernel？Volta、Ampere 的 SM、Warp、CUDA Core、Tensor Core 如何协作？",
      "answer": "CPU 将 kernel 和启动配置提交到 stream。GPU 把 grid 中能满足寄存器、共享内存等资源要求的 block 分配到 SM。SM 把线程按 32 个组成 Warp，调度器选择就绪 Warp 发射指令。CUDA Core 承担常规标量运算，Tensor Core 执行矩阵乘加。\n\n线程先用合并访存把矩阵块送入片上存储，再以适合 MMA 的布局提供操作数。Volta 引入 Tensor Core，Ampere 增加 TF32、BF16 等路径及 global 到 shared 的异步复制，可用多级缓冲隐藏访存。"
    },
    {
      "question": "CUDA 的 SRAM、寄存器、Shared Memory 和 Cache 怎么区分？",
      "answer": "SRAM 描述物理存储技术。程序员能显式组织复用的片上空间通常是 block 内共享的 Shared Memory。寄存器逻辑上按线程分配，溢出可能进入由显存承载的 local memory。L1/L2 由硬件缓存访问，L1 与 Shared 在一些架构共享片上容量，L2 跨 SM。优化时同时看复用、bank conflict、寄存器压力和驻留 block 数。"
    },
    {
      "question": "手撕 CUDA Reduce Sum，如何从线程内部分和归约到全局结果？",
      "answer": "线程先用 grid-stride loop 合并读取并在寄存器里累加。每个 Warp 用 shuffle-down 做树形归约，lane 0 将部分和写入 Shared Memory。block 同步后，第一个 Warp 读回这些和，缺项补 0，再做一次 Warp 归约。\n\n每个 block 写一个结果，下一次 kernel 继续归约，或每 block 做一次 atomicAdd。实现时可先固定 block 大小为 32 的倍数，让所有线程都参与归约、越界输入按 0 处理。浮点结果按容差检查。"
    },
    {
      "question": "手撕单链表反转，指针更新顺序是什么？",
      "answer": "初始化 prev 为空、cur 指向头。每轮先保存 next=cur.next，再让 cur.next=prev，然后把 prev 和 cur 分别推进到 cur、next。cur 为空时返回 prev。空链表和单节点自然成立，时间 O(n)，额外空间 O(1)。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-xhs-infra-1",
  "author": "十月海",
  "role": "AI Infra",
  "company": "小红书",
  "series": "oct-xhs",
  "title": "一面",
  "order": 1,
  "keywords": [
    "Ring Attention",
    "动态分块",
    "DCP + MTP"
  ],
  "sources": [
    {
      "label": "原帖 · 小红书一面",
      "url": "https://www.xiaohongshu.com/explore/6afc74e9000000002303f1e6"
    },
    {
      "label": "Ring Attention 论文",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "LMSYS 分块流水线",
      "url": "https://www.lmsys.org/blog/2026-01-15-chunked-pipeline/"
    },
    {
      "label": "vLLM 的 DCP 说明",
      "url": "https://docs.vllm.ai/en/latest/serving/context_parallel_deployment/"
    },
    {
      "label": "DCP 多 token 验证边界",
      "url": "https://github.com/vllm-project/vllm/issues/50391"
    }
  ],
  "questions": [
    {
      "question": "PCP=4 时，All-Gather 之后算一次，改成 Ring 分四块算，TTFT 为什么还可能降低？",
      "answer": "All-Gather 路径通常等完整 KV 就绪后才开始一大次 Attention。Ring 让本地 Q 先算本地块，同时收发下一块。四卡全覆盖时有四次块计算、三次相邻交换，分块仍覆盖同一批有效位置对。\n\n额外成本是更多 kernel 启动、同步、局部 softmax 合并和小块效率损失。用 trace 看关键路径上少等的通信是否大于这些开销，特别要扣掉通信与计算已经重叠的部分。"
    },
    {
      "question": "面对 256K 输入，如何在 PCP、PP 与 Chunked Pipeline Parallelism 之间选择？",
      "answer": "先用实际 KV 形状和每层耗时判断瓶颈。PCP 按序列并行长输入，适合有足够 Q 行且跨卡交换能被计算覆盖的场景。PP 按深度切权重，让相邻 stage 传激活，适合模型容量或跨节点通信受限的场景。\n\n长请求若只有一个 micro-batch，PP 会串行穿过所有 stage。将同一请求按 token 切成有序 chunk 才能填入流水线。对 MLA、GQA 等模型应分别估 KV 交换与投影耗时，同一设备预算实测 TTFT 和长尾。"
    },
    {
      "question": "PP=16 时如何切层？LM Head 和 MTP Head 会让最后一段变慢吗？",
      "answer": "通常让尾 stage 接输出归一化和 LM Head，词表投影本身还能做 TP。MTP 头的放置与执行阶段取决于模型及框架。按各层在目标 shape 下的实测耗时分配连续层，为 embedding、输出投影、采样与跨段传输预留预算。\n\n要区分完整 prompt 前向与只在最后位置取 logits 的路径。可给尾段少放几层，再从 timeline 看最慢 stage 是否转移。整个流水线的节拍由最慢的一段约束。"
    },
    {
      "question": "调度器启动时拟合的分块策略，如何适配运行时不同输入？与 LMSYS 方案怎么比较？",
      "answer": "启动时按序列长度和典型 shape 实测。LMSYS 的 SGLang 方案用二次函数拟合累计耗时 F(L)，运行时按每条请求的当前前缀 L 反求下一块 q，让 F(L+q)−F(L) 接近目标时长。比如命中更长历史后，同样的 8K chunk 读的 KV 更多，可以缩小 q。\n\n做页对齐、最小块长与平滑，限制碎片和过度切分。对比时列出拟合特征、是否按 stage 建模、是否覆盖 LM/MTP Head 和校准方式，再同配置比较预测误差、空闲时间与端到端 TTFT。"
    },
    {
      "question": "DCP 推理路径怎么走？为什么 KV 交错存，Q 还要做 All-Gather？",
      "answer": "把历史 token 按块轮流映射到 DCP ranks，任意增长阶段的 KV 长度更均衡。常见路径先在组内沿 head 维收集 Q，各卡查询自己的 KV 分片，保存局部输出 Oᵢ 和 LSEᵢ。\n\n合并时令 L=logsumexp(LSEᵢ)，把每卡 Oᵢ 乘 exp(LSEᵢ−L)，再按头做 Reduce-Scatter。这样传的是较小的 Q、统计量和输出。在本地已经具备组内完整 Q 的实现中，首个 Gather 可省略。"
    },
    {
      "question": "DCP 叠加 MTP 时，异构 Mask 到底异构在哪里？能在 softmax 时直接解决吗？",
      "answer": "原来每步一个 Q 时，本地最后的有效 KV 长度常能描述它的可见范围。MTP 一轮有多个 Q，每行拥有不同的全局因果截止位置，而交错分片后同一行在各卡上的有效 KV 数也不同。掩码可以同形，边界必须逐行逐卡正确。\n\n可在 softmax 前把不可见分数设为 −∞，也可给 kernel 传局部边界。仅传最终长度并套普通右下角因果模板，可能漏掉历史或放进未来 token。验收后还要修正缓存长度与候选 slot。"
    },
    {
      "question": "KV Cache 管理需要维护哪些关键状态？",
      "answer": "每个请求要知道逻辑序列长度、逻辑块到物理块的映射和新增 token 的写入槽位。共享前缀需要引用计数与一致的缓存键。投机验证要区分临时位置和已经提交的前缀。DCP 还需从全局位置推导本地所有者及有效长度，结束、抢占和回滚时同步回收。"
    },
    {
      "question": "手撕最大连续子数组和，如何处理全负数组？",
      "answer": "若要求子数组非空，用首元素初始化 end 和 best。后续对每个 x 更新 end=max(x,end+x)，再更新 best=max(best,end)。end 表示以当前位置结尾的最大连续和。全负时会返回最大的那个负数。时间 O(n)，额外空间 O(1)。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-ifly-infra-1",
  "author": "十月海",
  "role": "AI Infra",
  "company": "科大讯飞",
  "series": "oct-ifly",
  "title": "一面",
  "order": 1,
  "keywords": [
    "集合通信",
    "ZeRO",
    "线性注意力",
    "投机解码"
  ],
  "sources": [
    {
      "label": "原帖 · 一面上篇",
      "url": "https://www.xiaohongshu.com/explore/6ad2f3c10000000014032a81"
    },
    {
      "label": "原帖 · 一面下篇与作者补充",
      "url": "https://www.xiaohongshu.com/explore/6ad2f50d0000000001009cd7"
    },
    {
      "label": "NCCL 通信量口径",
      "url": "https://github.com/NVIDIA/nccl-tests/blob/master/doc/PERFORMANCE.md"
    },
    {
      "label": "vLLM 的 DCP 合并实现",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/attention/ops/dcp.py"
    },
    {
      "label": "DeepSpeed ZeRO",
      "url": "https://www.deepspeed.ai/tutorials/zero/"
    },
    {
      "label": "Muon 论文",
      "url": "https://arxiv.org/abs/2502.16982"
    },
    {
      "label": "DeepSeek-V4.1-Flash 技术报告",
      "url": "https://arxiv.org/abs/2609.19969"
    },
    {
      "label": "DSpark 论文",
      "url": "https://arxiv.org/abs/2607.05147"
    },
    {
      "label": "DPara 论文",
      "url": "https://arxiv.org/abs/2609.27396"
    },
    {
      "label": "Qwen3.5-35B-A3B 配置",
      "url": "https://huggingface.co/Qwen/Qwen3.5-35B-A3B/blob/main/config.json"
    },
    {
      "label": "vLLM 状态张量形状",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/model_executor/layers/mamba/mamba_utils.py"
    },
    {
      "label": "vLLM 混合缓存管理",
      "url": "https://docs.vllm.ai/en/latest/design/hybrid_kv_cache_manager/"
    }
  ],
  "questions": [
    {
      "question": "Ring Attention 怎么把通信藏在计算里？从时间线如何验证？",
      "answer": "把本地 Q 留在原卡，依次消费不同卡的 KV 块。计算当前块 Attention 的同时，通过另一条流异步发送当前块并接收下一块。双缓冲切换前等待接收完成，覆盖旧缓冲前确认本轮读和发送都已结束。\n\n用 Nsight Systems 或昇腾的 msprof 看各 rank 上通信与计算 kernel 的重叠区间、尾部等待和慢卡。最终比较同一输入和并发下的 TTFT。两条流时间上重叠时仍可能争抢 HBM 带宽。"
    },
    {
      "question": "4 卡各持有 S 字节输入，Ring All-Gather、Reduce-Scatter 和 All-Reduce 各发多少？",
      "answer": "按每卡单向发送统计。All-Gather 的每份输入长 S，最后每卡有 4S，经过 3 步每卡共发 3S。Reduce-Scatter 对四份等长输入逐元素求和，结果均分，每卡留下 S/4，发 3S/4。All-Reduce 每卡最终保留完整 S 字节和，先做 Reduce-Scatter 再 All-Gather，每卡共发 3S/2。\n\n后一阶段 All-Gather 的本地输入是 S/4，所以它只发 3S/4。若题里 S 指拼接后的总量，单独那次 All-Gather 的发送量也要改为 3S/4。"
    },
    {
      "question": "Ring Attention 和 DCP 分别在传什么？DCP 为什么 Gather Q 再 Reduce-Scatter？",
      "answer": "长 Prefill 的 Ring Attention 常让一段本地 Q 轮流看到全序列 KV。Decode 时每条请求的新增 Q 很短，DCP 让长历史 KV 按位置留在各卡。若 TP 已切 Q 头，就在 DCP 组内沿头维 All-Gather Q，各卡计算局部输出 Oᵢ 和 LSEᵢ。\n\n一种常见合并路径先收集 LSE，算 L=logsumexp(LSEᵢ)，各卡用 exp(LSEᵢ−L) 重加权 Oᵢ。最后 Reduce-Scatter 同时完成求和和按头分片，接回 TP 输出投影。"
    },
    {
      "question": "TP 切 QKV、O 投影和 FFN 时，怎样避免多一次通信？",
      "answer": "按 Y=XW 记法，QKV 沿 W 的输出维列切，每卡拿完整的若干 head，独立做 Attention。O 投影沿输入维行切，直接消费本地分片，末尾归约部分和。FFN 的 gate/up 也沿输出维切，逐元素激活后直接接行切的 down。PyTorch Linear 存的是转置权重，看代码时要把轴对调。"
    },
    {
      "question": "7B 模型用 Adam 训练要多少显存？ZeRO 各阶段能省到多少？",
      "answer": "先约定混合精度配置。每参数有 BF16 权重 2 B、BF16 梯度 2 B、FP32 主权重 4 B、Adam 一二阶矩 8 B，合计 16 B。7B 参数约占 112 GB，其中模型权重 14 GB、梯度 14 GB，主权重和矩估计共 84 GB。\n\n设数据并行度为 p。ZeRO-1 分优化器状态，单卡约 28+84/p GB。ZeRO-2 再分梯度，约 14+98/p GB。ZeRO-3 连权重也分，常驻约 112/p GB。峰值另加激活、临时聚合、通信缓冲和工作区。FP32 梯度或省去主权重都会改变口径。"
    },
    {
      "question": "训练在哪个阶段容易 OOM？Activation Checkpointing 省掉了什么？",
      "answer": "前向末尾通常仍保留大量反向要用的激活。反向开始后，尚未释放的激活又会和梯度、临时工作区、ZeRO 参数聚合重叠。第一次优化器更新还可能新建矩估计。因此要给前向、反向和 step 分别打点，测峰值和分配栈。\n\nCheckpoint 只保留分段输入等必要状态，反向时重跑部分前向来恢复中间量，用计算换显存。也可缩小 micro-batch、用梯度累积维持全局 batch，并按瓶颈选序列分片、FlashAttention 或激活卸载。"
    },
    {
      "question": "Muon 优化器怎么更新参数？哪些参数通常仍用 AdamW？",
      "answer": "Muon 先累积动量，再对二维权重的动量矩阵迭代做近似正交化，常用 Newton–Schulz 迭代近似矩阵极分解的正交因子。这样会改变不同奇异方向的相对更新幅度。常见配方将它用于隐藏层矩阵，embedding、输出头、偏置和归一化参数另用 AdamW。分布式实现需要处理矩阵分片及更新尺度。"
    },
    {
      "question": "DeepSeek 的非对称 Encoder–Decoder 怎样降低 Prefill 成本？",
      "answer": "以 V4.1-Flash 的 CED 为例，前 20 层是因果编码器，后 20 层是解码器。解码器全局 KV 可以从编码器末层表示投影出来，因此大部分输入 token 可跳过完整解码器计算。滑动窗口部分仍需在输入尾部做有限重放。生成时每个新 token 走完整路径。报告给出的每 token 激活参数量约为 Prefill 8B、Decode 16B。"
    },
    {
      "question": "DSpark 如何改进并行起草？还能从哪一步继续压时延？",
      "answer": "DSpark 先并行算整块 logits，再由轻量 Markov head 根据上一个实际 token 逐位修正，缓解块尾不连贯。Confidence head 预测每位的条件接受率，调度器结合负载选验证长度。\n\nDPara 进一步把下一轮起草和当前轮验证重叠，为不同接受边界预计算表示，等实际边界和 bonus token 出来再接轻量 head。额外预计算也占带宽，比较时要固定 Target、并发、采样和任务分布，观察每个实际输出 token 的成本。"
    },
    {
      "question": "Qwen3.5 的线性注意力如何省 KV？单卡、两千多 token 的请求一定受益吗？",
      "answer": "GQA 让多组 Q 共用较少的 KV head，但历史 KV 仍随序列增长。Gated DeltaNet 将历史信息更新进固定大小的递归状态，并维护短卷积状态。混合模型还保留一部分全注意力层，这些层的 KV 仍随长度增长。\n\n短请求下，固定状态占用、状态读写和 kernel 启动可能比扫描短 KV 更贵。单卡先核对权重精度、工作区和缓存能否放下，再测真实长度下的 TTFT、TPOT 和任务质量。"
    },
    {
      "question": "Qwen3.5-35B-A3B 的状态缓存怎么估？题设写了 48 层，该怎么算？",
      "answer": "先核对配置。公开的 35B-A3B 文本主干有 40 层，其中 30 层线性注意力、10 层全注意力。按单请求、每层仅保留一个当前状态、无投机额外槽位计算，递归状态按 FP32 每层 32×128×128×4 B=2 MiB，30 层共 60 MiB。卷积保留 3 步、按 BF16 计算，额外约 30×3×8192×2 B=1.41 MiB。\n\n全注意力层若用 BF16 KV，每 token 另需 10×2×2×256×2 B=20 KiB。若面试官明确假设 48 层都是相同线性层，仅递归矩阵为 96 MiB。若按 3∶1 混排则是 36 个线性层，共 72 MiB，卷积与常规 KV 另计。"
    },
    {
      "question": "State Cache 为什么更难复用前缀？把 Block Size 调小一定好吗？",
      "answer": "全注意力 KV 可以按页找到每段历史，递归状态通常只代表处理到某个边界后的结果。若两条请求在第 3000 个 token 后分叉，而最近快照在 2048，就要从那里重放剩余 952 个 token，且卷积状态也要同步恢复。\n\n边界越密，重放越短，但大矩阵快照写入和显存开销越高，反而可能挤掉更多前缀。可对长公共前缀或分叉点选择性存快照，按命中带来的重算节省与驻留字节选间隔。"
    },
    {
      "question": "缓存管理怎样统一适配 GQA、MLA、线性状态和 MTP？",
      "answer": "让每类层声明缓存规格，包括状态形状、dtype、页字节数、位置映射、是否滑窗和回滚方式。管理器负责分组、分配、引用计数和回收，算子按约定读取页表。GQA 存 K/V 头，MLA 可存压缩潜向量与 RoPE 分量，递归层还要有状态快照。\n\n多 token 验证先写临时状态，只提交命中的连续前缀。常规 KV 可回退逻辑长度，递归状态若被原地覆盖，则要靠中间状态或从检查点重放来恢复。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-ifly-infra-2",
  "author": "十月海",
  "role": "AI Infra",
  "company": "科大讯飞",
  "series": "oct-ifly",
  "title": "二面",
  "order": 2,
  "keywords": [
    "连续批处理",
    "DCP + MTP",
    "动态分块",
    "Ring Attention"
  ],
  "sources": [
    {
      "label": "原帖 · 科大讯飞二面",
      "url": "https://www.xiaohongshu.com/explore/6aeab7ec000000000303bbc0"
    },
    {
      "label": "vLLM 调度和性能调优",
      "url": "https://docs.vllm.ai/en/latest/configuration/optimization/"
    },
    {
      "label": "vLLM-Ascend 上下文并行设计",
      "url": "https://docs.vllm.ai/projects/ascend/en/main/developer_guide/Design_Documents/context_parallel.html"
    },
    {
      "label": "DCP 与投机验证的掩码讨论",
      "url": "https://github.com/vllm-project/vllm/issues/50391"
    },
    {
      "label": "SGLang 动态分块",
      "url": "https://www.lmsys.org/blog/2026-01-15-chunked-pipeline/"
    },
    {
      "label": "Ring Attention 论文",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "强化学习与基站休眠控制",
      "url": "https://arxiv.org/abs/2101.08391"
    }
  ],
  "questions": [
    {
      "question": "Continuous Batching 为什么比 Static Batching 更适合在线生成？",
      "answer": "静态组批时，不同输出长度会让已结束的槽位空等。连续批处理把调度粒度缩到推理迭代，完成的请求退出，释放它独占的 KV 块或递减共享块引用计数，新请求按 token、序列数和缓存预算补入。这样能减少长尾请求造成的空闲。"
    },
    {
      "question": "新请求如何加入正在 Decode 的批次？Prefill 和 Decode 谁优先？",
      "answer": "新请求先处理未命中的输入，建立 KV 后才能逐步生成。支持混批的引擎可把已有请求的下一步与新请求的一段 Prefill 打包，用每条序列的长度、位置、块表和写入地址隔离各自的 attention。\n\n以启用 Chunked Prefill 的 vLLM V1 常见策略为例，先安排待执行的 Decode，再用剩余 token 预算推进 Prefill。具体优先级还受调度策略、抢占和资源限制影响。"
    },
    {
      "question": "Chunked Prefill 如何影响 TTFT 与 TPOT？",
      "answer": "一次塞进很长的 prompt 会让正在流式输出的请求等待。拆小后每轮阻塞缩短，通常有利于 ITL 和 TPOT，但长请求可能要跨更多轮才能拿到首 token。增大 token 预算可能改善 TTFT，同时拉长单轮执行时间。按输入输出分布和并发扫参数，比较分位数与 SLO 内吞吐。"
    },
    {
      "question": "DCP+MTP 为什么要给各 rank 构造不同的可见边界？需要改 Attention kernel 吗？",
      "answer": "验证多行 Q 时，每一行只能看自己的历史。DCP 切分了 KV，因而同一全局截止位置映射到各 rank 的本地长度不同。把本地 KV 的全局位置记作 g，query 位置记作 t，就按 g≤t 掩码并排除 padding。\n\n若后端已支持逐行长度、位置偏移或显式 mask，可优先改元数据与调度。若强制从单个末尾长度推导整块因果边界，就要扩展 kernel 或切换实现。拿短序列、非整除和空分片逐行对齐单卡 logits、LSE 和验收结果。"
    },
    {
      "question": "流水线空闲时间怎么定义？动态 Chunk 为什么能缓解 Bubble？",
      "answer": "可记录各 stage 的计算、传输及等待区间，分别统计填充排空空闲和负载不均导致的等待。多卡空闲相加是设备时间，关键路径缩短才是请求延迟收益。\n\n对 L 长的前缀和 q 长的新块，Attention 的工作量约随 qL+q(q+1)/2 增长，线性层大致随 q 增长。用硬件实测参数反求接近目标时长的 q，越到后段越适当缩小，避免慢块拖住整个流水线。"
    },
    {
      "question": "Ring Attention 解决的通信问题是什么？它和 TP、PCP、具体模型有什么关系？",
      "answer": "它把长序列 Attention 所需的远端 KV 分成多轮传递，当前块计算和下一块传输可以重叠。Q 行留在本地，循环更新在线 softmax 的统计量，从而减少对一次性收齐 KV 的依赖。\n\n这种算法利用序列分片，可以与按头切的 TP 叠加，适用于多种模型。迁移时要核对 K/V 或 MLA 潜表示布局、因果边界、稀疏选择和通信带宽。"
    },
    {
      "question": "用 AI Agent 复现推理论文时，怎么验证代码和实验可信？",
      "answer": "先固定论文版本、模型、数据、精度、硬件和指标口径，要求 Agent 把每个假设对应到实验。先用小规模可手算样例和参考实现核对，再在相同条件下测基线和优化版。\n\n保存代码版本、命令、原始日志和 trace。验收时复跑关键实验，检查预热、同步、样本数、误差阈值与消融，避免把更少的输出 token 或额外缓存命中当成算法加速。"
    },
    {
      "question": "强化学习怎样用于通信系统节能？",
      "answer": "以基站休眠为例，状态可含时段、历史流量、当前负载与邻站余量，动作是开启、休眠或切换功率档位。奖励计入能耗、服务质量下降和频繁切换的代价。用流量轨迹回放，对比常开与阈值策略，在覆盖、时延和丢包约束下评估节能收益。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-sense-infra",
  "author": "十月海",
  "role": "AI Infra",
  "company": "商汤科技",
  "series": "oct-sense",
  "title": "推理优化面试",
  "order": 1,
  "keywords": [
    "Ring Attention",
    "KV 容量",
    "全局路由",
    "二分答案"
  ],
  "sources": [
    {
      "label": "原帖 · 商汤推理优化与作者补充",
      "url": "https://www.xiaohongshu.com/explore/6aeabadd0000000016030f2b"
    },
    {
      "label": "Ring Attention 论文",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "PagedAttention 论文",
      "url": "https://arxiv.org/abs/2309.06180"
    },
    {
      "label": "DeepSeek-V3 的 MLA",
      "url": "https://arxiv.org/abs/2412.19437"
    },
    {
      "label": "DistServe 论文",
      "url": "https://arxiv.org/abs/2401.09670"
    },
    {
      "label": "Dynamo 路由设计",
      "url": "https://docs.nvidia.com/dynamo/knowledge-base/modular-components/router/router-design"
    },
    {
      "label": "vLLM 前缀缓存与块回收",
      "url": "https://docs.vllm.ai/en/latest/design/prefix_caching/"
    }
  ],
  "questions": [
    {
      "question": "Ring Attention 相对先 All-Gather 全部 KV 有何收益？什么时候会更慢？",
      "answer": "把等待整份 KV 的依赖改成逐块消费。计算流先处理本地块，通信流发送当前块并接收下一块，用事件管理可读和可复用边界。逐块保存输出与 LSE，再用全局归一化权重合并。\n\n长 Prefill 的块计算时间足够覆盖传输时，能缩短关键路径，还能省下完整聚合的临时显存。短输入、分块太细、因果负载不均或 P2P 竞争带宽时，额外启动和多次合并可能让延迟上升。"
    },
    {
      "question": "一个请求进推理引擎后经历什么？Prefill 和 Decode 各卡在哪里？",
      "answer": "接入层分词并检查长度，路由到 worker。调度器查前缀、分配缓存块、按 token 预算组批。Prefill 处理尚未命中的输入并给出首个预测，随后逐轮 Decode、采样、流式返回，结束或取消后归还活跃引用。\n\n长 Prefill 常有大 GEMM 和密集 Attention，容易受算力限制。低并发 Decode 每轮新增 token 少，读权重和历史 KV 的带宽常占主导。要分阶段看时间线和算术强度。"
    },
    {
      "question": "PagedAttention 和 Continuous Batching 分别解决什么问题？吞吐涨了，P99 TTFT 还会变差吗？",
      "answer": "PagedAttention 用块表映射分散的 KV 页，减少预留与碎片浪费。Continuous Batching 在迭代边界让已结束请求退出、新请求加入，提高计算资源利用率。\n\n吞吐提高也可能伴随排队变长，例如过度优先 Decode、单轮批量过大或长 Prefill 阻塞。拆开排队和实际 Prefill 耗时，按输入长度和请求速率对比 P95/P99 TTFT，再调新请求准入与分块预算。"
    },
    {
      "question": "32768 token、8 个 KV 头、头维 128、FP16 时，KV Cache 多大？MLA 怎么换算？",
      "answer": "按一条请求、一层、K/V 等宽算，2×32768×8×128×2 B=134,217,728 B=128 MiB。若有 32 层即 4 GiB，另计页尾浪费和元数据。单卡占用还要看 KV 头是否真正分片或被复制。\n\n若 MLA 后端保存压缩 latent 和解耦 RoPE 分量，按 T×层数×(latent 维度+RoPE 维度)×元素字节估算。以 512+64、BF16 为例，相同长度每层约 36 MiB。"
    },
    {
      "question": "算子占基线耗时的 10%，局部加速 2～3 倍，端到端最多提多少？",
      "answer": "假设剩余部分完全相同、算子耗时都在关键路径上，整体加速比为 1/(0.9+0.1/s)。局部 2× 时约 1.053×，3× 时约 1.071×，即端到端耗时减少 5% 到 6.67%。即使把这部分完全消除，上限也是约 1.111×。"
    },
    {
      "question": "4 台 8 卡 B300 怎样组合成稳定的低延迟服务？TP、DP 与 P/D 比例怎么选？",
      "answer": "先按权重、目标上下文、并发 KV 和工作区算单副本容量。若模型一机能放下，可以拿每机一个 TP8 副本、共四副本作为基线，再测更小 TP 加更多副本。若长短请求干扰明显，比较 P/D 分离，优先把频繁通信留在机内。\n\n用同一流量回放测每个 P 副本的有效输入 tokens/s、每个 D 副本的有效输出 tokens/s。按到达率乘平均未命中输入或输出长度，分别除以对应容量估副本数。再按卡数、KV 链路、尾延迟与故障余量修正。"
    },
    {
      "question": "多机如何暴露统一 HTTP 服务？全局 Router 和本地 Scheduler 怎么分工？",
      "answer": "入口统一鉴权、限流和流式响应。Router 根据健康状态、预计排队、缓存位置与链路代价选 worker，分离部署时分别为 P、D 选址并跟踪 KV 交接。本地 Scheduler 负责槽位、KV 页、每轮 token 预算和组批。\n\n每个请求保留唯一 ID，取消、超时和故障都要回收状态。首 token 发出前可以按幂等策略重试，流式输出后需要明确的续传语义，防止重复返回内容。"
    },
    {
      "question": "vLLM 已经支持前缀缓存，为什么还要全局调度？没有共享 KV 池怎么做？",
      "answer": "单实例只知道自己有哪些缓存。全局索引可订阅各 worker 的块创建和淘汰事件，按模型版本、前缀哈希、租户等记录位置和有效期。Redis 一类服务适合保存这些元数据，KV Tensor 仍可放在各卡 HBM 或配置好的下层缓存里。\n\n新请求按最长连续命中长度估算能少算多久，再扣除队列和负载代价。即使完全没有跨节点 KV 复制，也能直接把请求派到已有缓存的 worker。"
    },
    {
      "question": "热点前缀何时该分流、复制或重算？显存紧张时如何淘汰？",
      "answer": "若多排队的时间超过命中节省的 Prefill 时间，就应分流。远端复制要估算固定启动、KV 字节数/有效带宽、排队和布局转换。比目的端重算更便宜，或可被后续多次复用摊薄时，才值得复制。\n\n先保护活动与传输中的块，空闲块按近期访问、复用频率和每字节节省的重算时间淘汰。长前缀常共享前部，优先回收很少复用的尾部能保留更多有效命中。"
    },
    {
      "question": "路由命中后缓存被淘汰怎么办？RDMA 复制期间怎么保护源块？",
      "answer": "索引只给候选位置。真正复制前向源端校验 key 和版本，原子获取引用或限时租约，再给目的端预留槽位。复制完成、校验通过后再发布新映射并释放引用。超时或失败要清理目的端和源端资源。\n\n若拿租约时已失效，重新查找其他副本，或复用仍在的较短前缀，重算缺失后缀。不能凭旧物理地址直接读取已被重用的页。"
    },
    {
      "question": "手撕代码 · 将数组分成 k 段，让各段和的最大值尽量小，怎么做？",
      "answer": "按非负数组、恰好 k 个非空连续段理解。答案下界是最大元素，上界是总和。二分上限 x，贪心从左向右累加，一旦加入下一个数会超过 x，就切出新段。若所需段数不超过 k，x 可行，继续缩小上界。\n\n非负数使继续切分不会增大最大段和，故能从少于 k 段补到 k 段。时间 O(n log(总和+1))，额外空间 O(1)。若允许负数，需重新推导判定，例如用前缀和做分段 DP。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-teleai-infra-1",
  "author": "十月海",
  "role": "AI Infra",
  "company": "TeleAI",
  "series": "oct-teleai",
  "title": "一面",
  "order": 1,
  "keywords": [
    "上下文并行",
    "MLA",
    "多模态后训练",
    "Rollout"
  ],
  "sources": [
    {
      "label": "原帖 · 一面上篇",
      "url": "https://www.xiaohongshu.com/explore/6ad2ee2c000000000a01e7a6"
    },
    {
      "label": "原帖 · 一面下篇与作者补充",
      "url": "https://www.xiaohongshu.com/explore/6ad2ef4f000000001500052f"
    },
    {
      "label": "DeepSeek-V3.1 模型卡",
      "url": "https://huggingface.co/deepseek-ai/DeepSeek-V3.1"
    },
    {
      "label": "DeepSeek-V3.1 结构配置",
      "url": "https://huggingface.co/deepseek-ai/DeepSeek-V3.1/blob/main/config.json"
    },
    {
      "label": "昇腾多机 PD 部署示例",
      "url": "https://docs.vllm.ai/projects/ascend/en/v0.23.0/tutorials/features/pd_disaggregation_mooncake_multi_node.html"
    },
    {
      "label": "vLLM-Ascend 上下文并行",
      "url": "https://docs.vllm.ai/projects/ascend/en/main/developer_guide/Design_Documents/context_parallel.html"
    },
    {
      "label": "DSpark 论文",
      "url": "https://arxiv.org/abs/2607.05147"
    },
    {
      "label": "verl 性能调优",
      "url": "https://verl.readthedocs.io/en/latest/perf/perf_tuning.html"
    },
    {
      "label": "verl Rollout 校正",
      "url": "https://verl.readthedocs.io/en/latest/algo/rollout_corr.html"
    }
  ],
  "questions": [
    {
      "question": "CP、SP 和 PCP 分别在哪些算子上分摊了工作？",
      "answer": "CP 把同一条长序列按位置拆分，Attention 需要跨卡补齐可见 KV 的信息。PCP 特指在 Prefill 阶段利用大量 query 位置并行，主要看长输入的 TTFT 和显存。\n\nSP 要先说清框架。在 Megatron TP 的典型语境中，SP 让 LayerNorm、Dropout 等操作处理按序列切开的激活，并在 TP 线性层附近用 All-Gather/Reduce-Scatter 转换布局。其他框架也可能把更广义的序列切分称为 SP。"
    },
    {
      "question": "如何把 Ring Attention 对 TTFT 的贡献从其他优化里拆出来？",
      "answer": "固定硬件、拓扑、并行度、精度、缓存状态、输入长度与并发。先比较整段 Gather 与逐块 Ring，再逐项加入异步重叠和分块调整。每组预热后，测 TTFT 分位数、Attention kernel、未掩盖通信和排队耗时。\n\n若整体声称节省 40% 时间，先确认可优化的关键路径原来至少占 40%，再检查测试是否同时改变 batch、命中率或调度参数。"
    },
    {
      "question": "动态 Chunk Size 如何从历史 KV 长度自动算出来？",
      "answer": "对历史长度 H 和新块 q，因果 Attention 访问的位置对约为 qH+q(q+1)/2。固定 q 时，后面的块更慢。先用少量 profile 拟合线性层、Attention 和通信的联合耗时函数，再在满足显存、页对齐与 token 上限的 q 中，寻找最接近目标时长的一档。\n\n用最长 stage 的有效耗时做预算，避免其他 stage 长时间等它。缓存按实际命中长度初始化 H，输入长度或设备拓扑改变时校准模型。"
    },
    {
      "question": "DeepSeek-V3.1 有哪些影响部署的结构？假设上下文为 256K，单请求 MLA 缓存多大？",
      "answer": "MoE 决定专家放置和路由通信，MLA 缓存压缩潜向量与 RoPE 分量，MTP 可用于生成草稿。官方模型卡标注的上下文是 128K，256K 在这里作为容量假设。\n\n按 T=262144、主干 61 层、每层每位置存 512 维 latent 和 64 维 RoPE、两者 BF16，逻辑数据为 262144×61×(512+64)×2 B≈17.16 GiB。128K 同口径约 8.58 GiB。实际每卡另看复制、位置分片、辅助层和页对齐。"
    },
    {
      "question": "MTP 和 DCP 各解决什么问题？怎样判断两者叠加有收益？",
      "answer": "MTP 借助模型附加预测模块提出多个后续 token，交给主干一次验证，减少串行轮次。DCP 让多个 rank 各自读取部分长历史 KV，降低单卡容量与读取开销。二者可单独使用。\n\n比较都关、只开 MTP、只开 DCP、同时开四组。固定采样、长度分布和批量，测每轮产出、Verify 耗时、跨卡合并耗时与 TPOT，再比较同一时延约束下的可承载并发。"
    },
    {
      "question": "给 DSpark 接入 DCP，哪些 MTP 的掩码逻辑可以复用？",
      "answer": "Target 对一条链做并行验证时，可以复用从全局位置推导本地因果边界的逻辑。每个 query 只统计归属本 rank 且位置不超过自己的 KV。整行无有效 KV 时让该分片的合并权重为零。\n\nDSpark 的 Draft 使用块内并行注意力，Markov head 按前一采样值修正分数。自适应验证还可能使各请求宽度不同。要重建 Draft 可见域、每行偏移、slot 映射和回滚长度。测试覆盖不整除、空分片、首位拒绝、全接受和变长混批。"
    },
    {
      "question": "671B MoE 有更多设备时怎么部署？单个 A3 节点会把 P/D 拓扑固定成 16 卡吗？",
      "answer": "先用总权重字节、KV、工作区和内存余量算副本所需设备。每 token 只激活少数专家，所有常驻专家权重仍要能放下。16 个可见设备可以是某个示例的配置，实际组大小要读具体机器的设备枚举、互联域和后端约束。\n\nP 侧看长输入吞吐与 TTFT，评估 TP、PCP 或 PP。D 侧看 KV 容量、TPOT 和专家通信，比较 TP、DP、EP、DCP 组合。P 可以跨节点，但应同时验证跨节点 collectives、P→D 的 KV 重排与链路带宽。"
    },
    {
      "question": "为什么已有通用 KV Cache 管理器，换一个模型还会涉及适配？",
      "answer": "管理器能统一处理页分配、前缀查找和引用回收，但后端所需缓存形状、压缩格式、页大小及位置到 slot 的映射可能不同。让层声明规格，调度器依规格分配，后端负责写入和读取具体布局。\n\n已有模型能跑时，增量工作可能是减少重复存储、支持分布式交接或投机回滚。先用单卡短序列对齐 logits，再测长序列、跨页、缓存命中和抢占恢复。"
    },
    {
      "question": "多模态后训练相比纯文本，数据、训练流水线和评测要改哪些地方？",
      "answer": "除文本外，还要校验图文配对、分辨率和占位符顺序，用同一处理器生成视觉张量和位置元数据。按视觉 token 加文本 token 的总成本组批，明确视觉编码器、投影层和语言模型哪些参数更新，监督掩码只覆盖训练目标。\n\n评测按任务拆开。视觉问答查回答正确性、OCR 和定位，图像生成查提示词遵循、视觉质量与人工偏好。做成对对照或替换图像，检查模型是否真正利用视觉信号。"
    },
    {
      "question": "多模态 RL 流程如何从文本 RL 迁移？",
      "answer": "采样、打分、估优势、更新策略和同步权重的主循环可以复用。图像输入需要在训练器和推理引擎使用一致的预处理、视觉位置和 token 展开规则。奖励端还要拿到原图或生成结果，才能评估跨模态一致性。\n\n对图文输入、文本回答的任务，策略损失通常只落在回答 token 上。图像生成若采用扩散过程，要按对应生成轨迹定义动作、概率和奖励，不能直接套用文本 token 的 log-prob。"
    },
    {
      "question": "如何组织千卡训练的启动、性能排查和故障恢复？GPU 到 NPU 迁移要看什么？",
      "answer": "先验证单机小规模的 forward、梯度和 loss，再按拓扑划分数据、张量、流水线与专家并行组。多机启动要配齐 rendezvous、rank、设备绑定、数据分片和分布式检查点。恢复时连同优化器、随机数、学习率与样本进度一起核对。\n\n扩大规模后按最慢 rank 排查数据供给、算子回退、通信重叠、显存峰值和故障率。迁移到 NPU 时逐项核对 dtype、布局、编译图、融合算子与 HCCL 拓扑，拿同一 workload 的数值误差和每步耗时做判断。"
    },
    {
      "question": "强化学习 Rollout 和在线推理的优化目标有什么区别？吞吐不足时先看什么？",
      "answer": "在线服务要约束每个请求的 TTFT 和流式延迟。同步 RL 常由最慢一批生成、奖励、训练及权重同步共同决定一轮时间。先画出各阶段和各 worker 时间线，按长度分桶看空转、长尾和 KV 压力。\n\n可用连续批处理、共享 prompt 前缀、动态工作分配、合适的 TP/DP 和精确投机采样。若推理已很快，就查奖励阻塞、权重传输和训练等待。异步流水还要限制策略版本滞后。"
    },
    {
      "question": "哪些优化会带来训推不一致？怎么定位和缓解？",
      "answer": "量化、不同 attention kernel、采样截断、模板或多模态预处理差异，以及 rollout worker 权重过期，都可能让采样策略和更新时使用的概率偏离。先固定同一份权重和同一串 token，逐位置对比训练与推理端 log-prob、分布距离和极端比值。\n\n优先修正输入、权重版本和概率口径。若仍存在可量化偏差，可保存行为策略 log-prob，在算法允许时使用有界重要性权重或过滤高偏差样本，并跟踪有效样本量与奖励稳定性。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-teleai-infra-2",
  "author": "十月海",
  "role": "AI Infra",
  "company": "TeleAI",
  "series": "oct-teleai",
  "title": "二面",
  "order": 2,
  "keywords": [
    "SFT 与 RL",
    "Rollout",
    "流水线",
    "KV 规格"
  ],
  "sources": [
    {
      "label": "原帖 · TeleAI 二面",
      "url": "https://www.xiaohongshu.com/explore/6ae004ef0000000018007b58"
    },
    {
      "label": "verl 性能调优",
      "url": "https://verl.readthedocs.io/en/latest/perf/perf_tuning.html"
    },
    {
      "label": "verl Rollout 校正",
      "url": "https://verl.readthedocs.io/en/latest/algo/rollout_corr.html"
    },
    {
      "label": "Ring Attention 论文",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "SGLang 动态分块",
      "url": "https://www.lmsys.org/blog/2026-01-15-chunked-pipeline/"
    },
    {
      "label": "vLLM 缓存规格实现",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/kv_cache_interface.py"
    }
  ],
  "questions": [
    {
      "question": "SFT 与强化学习各自优化什么？如何证明模型能力真的提升？",
      "answer": "SFT 提高示范回答的条件似然，适合学习指令格式、领域知识和示范行为。RL 从当前策略生成结果，根据奖励调整输出偏好，适合答案可验证或有可靠偏好信号的任务。\n\n固定解码预算，对照基座、SFT 和 SFT+RL 三组。除独立测试集的正确率外，还要看格式通过率、输出长度、通用能力回退和人工抽检。奖励上涨可能来自钻打分规则的空子。"
    },
    {
      "question": "后训练数据怎么筛选和清洗？如何防止评测泄漏？",
      "answer": "先校验格式、语言、对话角色和答案完整性，再按精确哈希与相似度去重。按题源或问题簇隔离训练和评测，检查改写、翻译及多轮变体。数学和代码样本用可复现的判题器验答案，偏好样本检查标注一致性。\n\n按任务、难度和长短样本分层抽检，记录各清洗阶段删掉的比例与原因。多模态另查图文错配、损坏图片和重复视觉内容。"
    },
    {
      "question": "把 vLLM 接进 RL 后，完整 Rollout 流程怎么走？还可以优化哪里？",
      "answer": "同一批 prompt 按策略版本生成多条回答，保留 token、有效长度和采样配置。奖励端评分，训练端按算法计算参考概率、优势与损失，更新后将权重同步给推理 worker。\n\n先测每一阶段的耗时占比。共享前缀减少多次 Prefill，动态组批和跨 worker 负载平衡减少长尾。若瓶颈在打分或同步，就做奖励并发、传输与计算重叠，并按模型版本管控样本新鲜度。"
    },
    {
      "question": "长序列 Attention 里，All-Gather 等待和因果负载不均分别怎么处理？",
      "answer": "如果算子必须等全部 KV 到齐才启动，换为按块传输和计算，用两组缓冲让下一块接收与当前块 Attention 重叠。每块返回局部结果与 LSE，再合并为全局 softmax。\n\n因果 Attention 的后段 query 行更长，可用首尾配对或按可见 KV 长度估算工作量重新分配。看各 rank 最慢时间、未覆盖通信和实际 TTFT，区分重叠收益与负载均衡收益。"
    },
    {
      "question": "等长 Chunk 为什么让 Pipeline 出现空等？动态分块怎么减少 Bubble？",
      "answer": "前一 stage 传出激活后，下一 stage 才能处理这一块。第一个块进入和最后一个块退出本来就会有气泡。自回归前缀增长又让后续等长块更慢，下游可能提前做完而等不到新输入。\n\n按历史长度、块长和最慢 stage 的 profile 估算耗时，为长历史分配较小的块，尽量让每个节拍等长。再把 P2P、调度和过小矩阵的损失算进去，同时检查 TTFT 与流水线利用率。"
    },
    {
      "question": "怎样统一 GQA 和 MLA 的缓存接口，避免模型分支扩散到调度器？",
      "answer": "把差异收敛到缓存规格和 attention backend。GQA 声明 K/V 头数、维度和 dtype，MLA 则声明潜向量与位置分量的存储方式。管理器据此计算页字节数、缓存分组和池容量，调度层只处理逻辑块和请求生命周期。\n\n新模型实现规格、页映射及读写 kernel 后，复用前缀查找、分配、回收和抢占路径。测试要覆盖跨页、异构层、缓存命中、分片转换与投机回滚。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-dewu-infra-1",
  "author": "十月海",
  "role": "AI Infra",
  "company": "得物",
  "series": "oct-dewu",
  "title": "一面",
  "order": 1,
  "keywords": [
    "CUDA Scan",
    "PyTorch",
    "并发"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6ad2ec76000000001b02349d"
    },
    {
      "label": "CPython 与 GIL",
      "url": "https://docs.python.org/3/c-api/threads.html"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    },
    {
      "label": "NVIDIA Warp 通信原语",
      "url": "https://developer.nvidia.com/blog/using-cuda-warp-level-primitives/"
    },
    {
      "label": "PyTorch DDP",
      "url": "https://docs.pytorch.org/docs/stable/generated/torch.nn.parallel.DistributedDataParallel.html"
    },
    {
      "label": "Transformer 论文",
      "url": "https://arxiv.org/abs/1706.03762"
    },
    {
      "label": "AlphaZero 搜索方法",
      "url": "https://deepmind.google/blog/alphazero-shedding-new-light-on-chess-shogi-and-go/"
    },
    {
      "label": "YouTube 的候选生成与排序",
      "url": "https://research.google/pubs/deep-neural-networks-for-youtube-recommendations/"
    }
  ],
  "questions": [
    {
      "question": "Python 线程适合哪些任务？GIL 会造成什么限制？",
      "answer": "启用 GIL 的 CPython 通常同一时刻只有一个线程执行 Python 字节码。网络和文件 I/O 等待期间可释放 GIL，线程能重叠这些等待。CPU 密集的纯 Python 计算可用多进程或释放 GIL 的原生算子。共享队列和复合读改写仍需同步。自由线程构建要另看扩展兼容性。"
    },
    {
      "question": "线程、Warp、Block、SM 的关系是什么？",
      "answer": "一个线程负责一份索引和私有状态。CUDA 把一个 Block 里的线程按连续编号分成每组 32 个的 Warp，由 SM 上的调度器挑选就绪 Warp 发指令。一个 Block 留在同一 SM 上，内部可共享 shared memory 并用块级屏障协调。每个 SM 能同时驻留几个 Block，取决于线程数、寄存器和共享内存用量。"
    },
    {
      "question": "手写 32 线程 Warp 的并行前缀和，为什么是 5 轮？",
      "answer": "每个 lane 起始拿一个值。按距离 1、2、4、8、16 从左边 lane 取上一轮结果，当前 lane 编号足够大时累加。每轮覆盖区间翻倍，5 轮就得到包含自己的前缀和。所有参与的 lane 先执行 shuffle，再判断是否相加。",
      "example": {
        "code": {
          "caption": "完整 Warp，含当前位置的前缀和",
          "text": "for (int d = 1; d < 32; d <<= 1) {\n    float left = __shfl_up_sync(0xffffffff, x, d);\n    if (lane >= d) x += left;\n}"
        },
        "text": "这段代码假设 32 个 lane 都活跃。尾段可让超出数组的 lane 以 0 参与，最后只写有效位置。"
      }
    },
    {
      "question": "输入有几百万项，怎么把 Warp Scan 扩展到整张卡？",
      "answer": "先在每个 Warp 内扫描，把各 Warp 总和写到共享内存。再由一个 Warp 扫描这些总和，各 Warp 加上前面 Warp 的累计值。跨 Block 时把每块总和写入临时数组，递归扫描块和，再把前面所有块的和加回对应元素。块内共享数据读写前后要同步，跨块阶段可用同一 stream 的 kernel 边界排序。"
    },
    {
      "question": "Transformer 一层的输入到输出怎样算？",
      "answer": "以常见的 Pre-Norm 解码器为例，先归一化并投影出 Q、K、V，用带因果掩码的 softmax(QKᵀ/√d) 对 V 加权，各头合并后做输出投影和残差相加。再经归一化、FFN 和第二次残差相加。生成阶段缓存历史 K/V，新 token 只需计算自己的投影，再读可见历史。"
    },
    {
      "question": "PyTorch 如何求梯度？梯度累积和多卡同步分别放在哪一步？",
      "answer": "Autograd 在前向记录反向所需的依赖，loss.backward() 沿图执行链式求导，默认把结果累加到可训练叶子参数的 .grad。多个等大小微批若各自 loss 取均值，先将 loss 除以累积步数再 backward，最后统一 step 和清梯度。有效 token 数不等时按总有效 token 数归一。DDP 前几步可用 no_sync 包住前向和反向，最后一步同步。"
    },
    {
      "question": "强化学习里的树搜索如何选择节点？",
      "answer": "若采用 MCTS，可用访问次数和回报均值做 UCT，或引入策略先验做 PUCT。沿选择分数最高的边向下走，遇到新叶子就扩展并估值，再把回报沿访问路径回传。高均值促进利用，低访问次数或高先验促进探索，最后按访问次数等规则选动作。"
    },
    {
      "question": "搜索推荐为什么常把召回和排序分开？",
      "answer": "召回从大候选池中便宜地找出几百到几千个候选，关注覆盖和召回率。排序对候选加入用户、物品和上下文交叉特征，估计点击或转化等目标。线上通常还要做去重、多样性和策略约束，同时观察模型质量和 P99 延迟。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-metax-infra-1",
  "author": "十月海",
  "role": "AI Infra",
  "company": "沐曦",
  "series": "oct-metax",
  "title": "一面",
  "order": 1,
  "keywords": [
    "P/D 分离",
    "KV 布局",
    "DP + EP",
    "MLA"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6acafce600000000140330b2"
    },
    {
      "label": "DeepSeek-V3.1 配置",
      "url": "https://huggingface.co/deepseek-ai/DeepSeek-V3.1/blob/main/config.json"
    },
    {
      "label": "DeepSeek-V4.1-Flash 论文",
      "url": "https://arxiv.org/abs/2609.19969"
    },
    {
      "label": "vLLM MLA 两种计算路径",
      "url": "https://docs.vllm.ai/en/latest/api/vllm/model_executor/layers/attention/mla_attention/"
    },
    {
      "label": "vLLM KV Cache 规格与分组",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/kv_cache_interface.py"
    },
    {
      "label": "vLLM NIXL Connector",
      "url": "https://github.com/vllm-project/vllm/blob/main/docs/features/nixl_connector_usage.md"
    },
    {
      "label": "DistServe 的 P/D 配置",
      "url": "https://arxiv.org/abs/2401.09670"
    },
    {
      "label": "Megatron 并行策略",
      "url": "https://docs.nvidia.com/nemo/megatron-bridge/latest/parallelisms.html"
    },
    {
      "label": "DeepEP 的 dispatch / combine",
      "url": "https://github.com/deepseek-ai/DeepEP"
    }
  ],
  "questions": [
    {
      "question": "有一批 910B 或 910C，怎么规划大 MoE 模型的 P/D 部署？",
      "answer": "先按具体卡型、可用显存、卡间带宽和精度估算每实例能放下的权重、KV 与工作区，再选最小可行并行度。P 侧重吞吐和 TTFT，可试较大计算块、TP 或长输入的 PCP。D 侧按 TPOT 和 KV 容量选择 TP、DP、EP 及必要的 DCP。P/D 卡数要用实际输入输出长度、前缀命中率和两侧单实例服务率配平。"
    },
    {
      "question": "为什么不能只加大 TP 或只扩 EP 来处理长上下文？",
      "answer": "TP 每层都有归约，跨慢速互联时通信延迟可能超过矩阵缩小带来的收益。EP 分摊的是 MoE 专家权重与计算，能间接给 KV 腾空间，单请求的历史 KV 仍需独立规划。先区分权重放不下、KV 容量不足、长 Prefill 太慢三类问题，再决定层间、头间或序列维如何切分。"
    },
    {
      "question": "P 端怎样把超长请求的 KV 交给 D 端？",
      "answer": "D 端预留接收块，两端交换请求标识、块表和布局，再由 KV Connector 驱动传输后端搬运有效块。长输入可分层、分块流水化，尽早发送已经生成的 KV，让后续层计算与传输重叠。P/D 的 TP 度或页布局不一致时要处理重分片与转换。估时至少要计入有效字节除以实测带宽、排队和重排。"
    },
    {
      "question": "假设把上下文扩到 256K，DeepSeek-V3.1 的 MLA 要搬多少数据？",
      "answer": "按 256×1024 个 token、61 个主干层、每 token 每层 512 维压缩向量和 64 维旋转位置分量、缓存 BF16 算，逻辑总量是 262144×61×576×2，约 17.16 GiB。实际传输再扣除已命中的块，另算对齐、额外层和重分片。公开配置的 max_position_embeddings 是 163840，256K 在这里是容量推演条件。"
    },
    {
      "question": "一个 chunk 在模型层和 KV 层分别是什么形状？",
      "answer": "连续批处理时，线性层常把本步实际处理的 token 打包为 [T,H]，T 是各请求本步 token 数之和。进入 Attention 后，普通 K/V 逻辑上各为 [T,Hkv,D]，写缓存时再按请求的块映射落位。MLA 则可持久保存 [T,压缩维度+位置维度]。T 反映当前输入量，历史长度由另一组元数据描述。"
    },
    {
      "question": "从 token 位置到 HBM 地址，中间经历哪些映射？",
      "answer": "页内放 B 个 token，位置 t 对应逻辑块 t//B 和偏移 t%B。块表查到物理块 b 后，扁平 slot 可写成 b×B+t%B。以连续 [块,页内位置,KV 头,头维] 为例，字节地址为 base+(((b×B+offset)×Hkv+h)×D+d)×元素字节数。底层先分配缓存池，slot 只决定写到哪一格。不同后端还可能拆分 K/V、按向量宽度重排或采用不同 stride。"
    },
    {
      "question": "KV 管理怎样同时支持 GQA、MLA 和新增模型？",
      "answer": "把每层的缓存需求变成显式规格，列出页大小、逻辑维度、dtype、是否滑窗和状态类型。按可兼容的页组织建立缓存组与物理池，调度器管逻辑块和生命周期，Attention 后端管布局及读写。新增模型通常先补规格映射，再验证跨页写入、前缀复用、抢占恢复和多卡分片。"
    },
    {
      "question": "同一个 MLA 模型为什么又能走 MHA 计算？长短序列怎样选？",
      "answer": "MLA 可以把潜向量上投影成各头 K/V，用普通多头 Attention 计算。也可以利用矩阵结合律，把 Key 上投影转到 Query 一侧，把 Value 上投影移到加权和之后，直接在潜空间读缓存。长历史、短 Query 的 Decode 更看重少搬 KV。长 Query 的 Prefill 可摊薄展开成本，常适合计算更规整的多头路径。"
    },
    {
      "question": "DP + EP 一层的数据流怎么走？怎么把专家结果还给下一层？",
      "answer": "Attention 的数据并行组各自处理本地请求。Router 选 top-k 专家，再按专家所在 rank 打包并 dispatch，目标卡按专家做分组 GEMM。combine 把结果发回原始 token 所在 rank，按路由权重合并并恢复顺序，接回本地残差和下一层。选 EP 度数还要考虑每专家 token 数、路由倾斜与跨节点字节量。"
    },
    {
      "question": "DeepSeek-V4.1-Flash 除了草稿解码，还有哪些推理相关设计？",
      "answer": "公开模型采用因果编码器和解码器，解码器的全局 KV 可由编码器末层特征投影生成，降低长输入预填充所需的激活参数量。CSA2 通过 Full、Reindex、Reuse 三类层共享部分 KV 或复用稀疏索引。分层索引器再把后续检索限制在候选池内，降低反复扫描长历史的成本。"
    },
    {
      "question": "只有一张加速卡，模型权重超出显存，还能怎样做功能验证？",
      "answer": "先看可用量化格式和精度底线。仍放不下时，可把部分层或冷专家放在主存，按执行顺序流式搬入，预留 KV 和工作区，限制上下文与并发。若连单层和临时缓冲都放不下，还需要进一步分块或让部分算子在 CPU 运行。主要代价是反复跨总线传权重。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-hunyuan-infra-1",
  "author": "十月海",
  "role": "AI Infra",
  "company": "腾讯混元",
  "series": "oct-hunyuan",
  "title": "一面",
  "order": 1,
  "keywords": [
    "Ring Attention",
    "动态分块",
    "DCP",
    "DSA"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6abbc4630000000002029864"
    },
    {
      "label": "Ring Attention",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "DeepSeek-V3.2-Exp 与 DSA",
      "url": "https://huggingface.co/deepseek-ai/DeepSeek-V3.2-Exp"
    },
    {
      "label": "SGLang 动态分块流水线",
      "url": "https://www.lmsys.org/blog/2026-01-15-chunked-pipeline/"
    },
    {
      "label": "华为 VPP 与 Pipelined Packing",
      "url": "https://arxiv.org/abs/2608.26523"
    },
    {
      "label": "vLLM 分区 Attention 结果合并",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/attention/ops/dcp.py"
    },
    {
      "label": "vLLM Ascend 上下文并行",
      "url": "https://docs.vllm.ai/projects/ascend/en/main/developer_guide/Design_Documents/context_parallel.html"
    }
  ],
  "questions": [
    {
      "question": "长序列 Attention 做双缓冲时，到底是哪两份数据在重叠？",
      "answer": "以同一请求的上下文并行为例，Q 留在本卡。算当前 K/V 块的同时，把它发往下一 rank，并把上一 rank 发来的下一块接到备用缓冲。收到新块且旧块的计算与发送都结束后才能换缓冲。每轮用在线 softmax 更新同一组 Q 的局部输出。"
    },
    {
      "question": "怎样判断切块和双流真的降低了 TTFT？",
      "answer": "固定模型、输入长度、前缀命中和卡数，依次比较整块 Gather、分块串行和分块重叠。看 timeline 中通信实际被计算覆盖的部分、末尾排空和 kernel 启动间隙。块太小会产生过多启动和同步，短 Query 或超高前缀命中时可重叠的计算也很少。"
    },
    {
      "question": "Pipeline bubble 怎么定义？为什么不能只查一个 chunk 大小的延迟表？",
      "answer": "先指定统计窗口，再算所有 stage 因依赖未就绪而空闲的时间占总可用 stage 时间的比例。相同大小的 chunk 也会因历史长度、批组成与位置不同而读不同数量的 KV。可按当前 query 量、已缓存长度和 stage 做多维 profile 插值，再用未参与拟合的请求验证预测误差。"
    },
    {
      "question": "固定 chunk 的 VPP 和动态分块怎样缓解流水线失衡？",
      "answer": "动态分块调每段 token 数，按预测时延把后面的长历史 chunk 适当切小。华为的推理 VPP 保持固定 chunk，在物理 stage 上拆虚拟阶段，按 V 形顺序遍历，让相邻 chunk 的轻重阶段互相填空。还可重叠收发并让下一条请求提前入流水。比较时要一起看 bubble、额外通信、TTFT 和吞吐。"
    },
    {
      "question": "把长上下文的调度模型从稠密注意力迁到 DSA 要改什么？",
      "answer": "稠密因果注意力可用每个 query 的可见长度估工作量。DSA 还要为历史位置打索引分数，然后只对筛出的 top-k 计算重注意力。建模时把 indexer、选取、离散 KV 读取、稀疏 Attention 分开测，不能只用稠密的 Q×历史长度外推。"
    },
    {
      "question": "DCP 从投影到输出，跨卡传什么？",
      "answer": "常见路径先在 DCP 组内收齐这组查询头，各卡读本地历史 KV，得到局部输出 Oᵢ 和行归一化统计量 LSEᵢ。令 L=logsumexpᵢ(LSEᵢ)，对每卡输出乘 exp(LSEᵢ−L)，再 Reduce-Scatter 求和并把头分回本地。具体实现也能用 All-to-All 交换局部输出与 LSE。"
    },
    {
      "question": "稀疏 Attention 的 top-k 集中在同一张卡怎么办？",
      "answer": "若 indexer 的候选也分布在多卡，可先取各卡局部 top-k，再比较带全局位置的候选得到全局 top-k。分数打平时用统一规则消歧。按位置交错分配 KV 能分散连续热点，仍可能出现内容相关倾斜。要量化每卡入选量，再比较移动选中 KV 和移动查询并合并部分结果的通信成本。"
    },
    {
      "question": "DCP 和 DP 如何选？",
      "answer": "DCP 把单请求长历史的 KV 读取和存储分摊给组内设备，代价是每层都可能有归并通信。DP 用不同副本处理独立请求，更适合一份副本已满足容量和时延、仍需扩大总吞吐的情况。按真实长度和并发比较达到相同 TPOT 时的可服务请求数。"
    },
    {
      "question": "手撕最长无重复子序列，怎样处理题意歧义？",
      "answer": "若要求连续，则求最长无重复子串。右指针扫描到字符 c 时，用 left=max(left,last[c]+1) 收紧窗口，更新 last[c] 和最大窗口长度，复杂度 O(n)。若允许跳过字符且每个字符最多一次，则答案长度就是不同字符个数。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-hunyuan-infra-2",
  "author": "十月海",
  "role": "AI Infra",
  "company": "腾讯混元",
  "series": "oct-hunyuan",
  "title": "二面",
  "order": 2,
  "keywords": [
    "MLA",
    "Ulysses",
    "Flux",
    "TP-MHA"
  ],
  "sources": [
    {
      "label": "原帖 · 二面上篇",
      "url": "https://www.xiaohongshu.com/explore/6ac9adf1000000001500368b"
    },
    {
      "label": "原帖 · 二面下篇",
      "url": "https://www.xiaohongshu.com/explore/6ac9b9e3000000001402dbf9"
    },
    {
      "label": "DeepSeek-V3.1 配置",
      "url": "https://huggingface.co/deepseek-ai/DeepSeek-V3.1/blob/main/config.json"
    },
    {
      "label": "DeepSeek-V3.2-Exp 与 DSA",
      "url": "https://huggingface.co/deepseek-ai/DeepSeek-V3.2-Exp"
    },
    {
      "label": "vLLM MLA 两种计算路径",
      "url": "https://docs.vllm.ai/en/latest/api/vllm/model_executor/layers/attention/mla_attention/"
    },
    {
      "label": "Flux 通算重叠设计",
      "url": "https://github.com/bytedance/flux/blob/main/docs/design.md"
    },
    {
      "label": "DeepSpeed Ulysses",
      "url": "https://github.com/deepspeedai/DeepSpeed/blob/master/blogs/deepspeed-ulysses/README.md"
    },
    {
      "label": "华为 VPP 与 Pipelined Packing",
      "url": "https://arxiv.org/abs/2608.26523"
    },
    {
      "label": "vLLM 分区 Attention 结果合并",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/attention/ops/dcp.py"
    },
    {
      "label": "多 token 验证的 DCP 边界讨论",
      "url": "https://github.com/vllm-project/vllm/issues/50391"
    }
  ],
  "questions": [
    {
      "question": "DeepSeek-V3.1 的 MLA 与 V3.2 的 DSA 有什么区别？",
      "answer": "MLA 把多头 K/V 的内容信息压到共享潜向量中，并单独存储旋转位置分量，降低每个历史位置占用的字节数。V3.2-Exp 在 V3.1-Terminus 基础上引入 DSA，用轻量 indexer 选出少量历史位置参与后续注意力。KV 表示和访问哪些位置是两个可组合的设计。"
    },
    {
      "question": "多轮对话命中很长前缀时，Ring Attention 的基线该怎么定？",
      "answer": "对话按实际 token 前缀找可复用块，复用后只为后缀构造新 Q/K/V，历史的 K/V 仍要被后缀 Q 访问。基线应启用同样的前缀复用、布局和精度，将长输入按命中率与有效新 token 数分桶。若新 Q 很短，优先比较发小 Q 到 KV 持有者、再合并局部输出的路径。"
    },
    {
      "question": "All-Gather KV 的峰值显存怎么估？Ring 能省多少？",
      "answer": "设某层要聚合的完整 KV 为 S 字节，均分给 p 卡。非原地 All-Gather 的输入分片占 S/p，输出需 S，若两份共存就是 S+S/p，另算工作区。Ring 只需常驻本地 Q、当前和下一块 KV，以及在线归并状态。全环遍历的单卡发送量仍可达 (p−1)S/p，省下的主要是完整聚合缓冲和暴露的等待。"
    },
    {
      "question": "256K 的 MLA 历史有多大？显存够时 DCP 还值得做吗？",
      "answer": "把 256K 当假设值。按 61 层、每层每 token 576 个 BF16 元素，单条序列约占 17.16 GiB 的逻辑缓存。若缓存完整复制，单卡还要为每个并发请求重复承担这部分占用。DCP 能减少单卡读量与副本，收益需抵消 Q 和局部结果的通信。可容纳两个请求本身并不能推出最优策略。"
    },
    {
      "question": "同样 8 张卡，TP 和 PCP 可以同时开吗？减少 TP 就能少传 KV 吗？",
      "answer": "若后端使用正交的 rank 组，可测 TP8、TP4×PCP2、TP2×PCP4。TP 缩小会让每卡负责更多头，层内归约组缩小。PCP 增大则可能增加序列维 K/V 交换。应按实际传输的张量布局分别核算两部分字节量，再比较 TTFT。具体组合取决于运行时支持的进程组。"
    },
    {
      "question": "MLA 只有一份压缩 KV，QKV 和输出投影怎么切 TP？",
      "answer": "共享压缩向量可在多个 rank 上复制，Q 展开和 KV 上投影则有按头划分的维度。走非吸收路径时，每卡可从潜向量生成本卡的多头 K/V，输出投影按输入通道切分后归约。共享的一份压缩缓存和展开后每个头的临时 K/V 需要分别核算。"
    },
    {
      "question": "权重吸收会改变结果吗？Prefill 为什么也会走非吸收路径？",
      "answer": "忽略数值舍入，内容分支可用 q·(Wₖc)=(Wₖᵀq)·c，把逐历史位置的上投影改到查询侧。Value 的线性上投影也可移到加权和之后。旋转位置分量仍按位置处理。Decode 少量 Q 读长历史，压缩读量很重要。Prefill 的 Q 多，展开后可复用 K/V，并用头维更小的成熟 Attention kernel。"
    },
    {
      "question": "双流之外，Flux 怎样把通信和计算重叠做细？",
      "answer": "双流的粗粒度实现常在一批数据就绪后才启动计算。Flux 的 All-Gather + GEMM 路径让线程块只等自己依赖的 tile 就绪，其余数据继续拷贝。GEMM + Reduce-Scatter 的部分实现把远端写入放进 epilogue。迁移到 Attention 时还要解决分块 softmax 合并、因果边界和通信缓冲复用。"
    },
    {
      "question": "Ulysses 与 Ring CP 的切分、通信和适用场景怎么比较？",
      "answer": "Ulysses 用两次 All-to-All 在序列分片与头分片间转换，先交换 Q/K/V，算完后再还原输出。Ring 保留本地 Q，让 KV 依次经过各卡。若 p 卡均切、全量 Q/K/V/O 各为 S 字节，忽略本地块，Ulysses 单卡发送约 4S(p−1)/p²，整环发送 KV 约 2S(p−1)/p。GQA、MLA 或因果跳块会改变口径。"
    },
    {
      "question": "DSA 能否直接用 Ulysses？",
      "answer": "先确认共享索引与压缩 KV 的维度能否按头并行。若各卡都要相同的 top-k 位置，索引可以统一产生后分发，或各卡分片打分再合并。只有一份共享 KV 时，纯按头重排可能复制大量历史。可按索引分布、选中 KV 字节量和通信次数选择保留序列分片或做混合切分。"
    },
    {
      "question": "为什么用 PP？大 EP 或 TP+EP 能取代吗？",
      "answer": "PP 按层摊分权重和逐层 KV，主要在相邻 stage 边界传激活，适合跨带宽较低的设备组。EP 只切专家，路由层需要反复 dispatch 与 combine。TP+EP 还要承担层内 collective。PP 的代价是单请求依次穿过各段及流水线空闲，比较时应看各段时延和跨节点的关键路径字节数。"
    },
    {
      "question": "长短请求混跑时，怎么填 PP 的空档？VPP 做了什么？",
      "answer": "先按历史长度预测每块开销，让长请求切成合适的块，短请求可整条插入后续可用槽位。每条请求带独立的序列边界、位置和块表，合批时保持注意力隔离。VPP 把物理 stage 进一步拆成虚拟阶段，按 V 形遍历重叠相邻块的轻重阶段，跨请求打包还可以缩短排空等待。"
    },
    {
      "question": "DCP 叠加 MTP 时，各卡为什么需要不同的因果边界？",
      "answer": "验证第 j 个位置时，要能看到完整已确认历史和本轮到 j 为止的前缀。每张卡只保存其中部分 KV，先用全局位置判断因果可见性，再按本地映射算出可见长度。即使某卡没拿到新增 token，也要贡献已有历史。完全无可见项的分片给零权重，验收后回收拒绝后缀。"
    },
    {
      "question": "Decode 访存瓶颈和跨机 EP 通信瓶颈怎么区分？EP32 怎么评估？",
      "answer": "本地访存看 HBM 读取量、带宽利用率以及读取权重或 KV 的时间。跨机通信看 dispatch、combine 的网络字节、等待和最慢 rank。评估 EP32 时固定流量，比较各层每专家 token 数、专家倾斜、跨机比例和能够被计算覆盖的部分，最后看 TPOT 与总输出吞吐。"
    },
    {
      "question": "手撕一个带 TP 的 MHA，前向需要哪些切分与通信？",
      "answer": "假设完整输入 X 在各卡复制，头数能被 p 整除。每卡拿 Q、K、V 投影各自对应的输出通道，独立做因果 Attention。输出投影按输入通道切分，各卡生成完整 hidden 大小的部分和，All-Reduce 后再加一次输出 bias。",
      "example": {
        "text": "下例省略 dropout 和 KV Cache。验证时从单卡同一套权重切片，对齐掩码、头顺序及 bias，再比较 p=1、2、4 的前向结果。",
        "code": {
          "caption": "按头切分的 MHA 前向伪代码",
          "text": "q, k, v = qkv_column_parallel(x)\nq, k, v = split_local_heads(q, k, v)\ny = causal_attention(q, k, v)\npartial = linear(merge_heads(y), wo_local, bias=None)\nreturn all_reduce_sum(partial, tp_group) + bias"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "oct-byte-infra-1",
  "author": "十月海",
  "role": "AI Infra",
  "company": "字节跳动",
  "series": "oct-byte",
  "title": "一面",
  "order": 1,
  "keywords": [
    "因果负载均衡",
    "DCP + MTP",
    "URL 解析"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6ab2030c0000000031003353"
    },
    {
      "label": "Ring Attention",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "vLLM Ascend 上下文并行",
      "url": "https://docs.vllm.ai/projects/ascend/en/main/developer_guide/Design_Documents/context_parallel.html"
    },
    {
      "label": "多 token 验证的 DCP 边界讨论",
      "url": "https://github.com/vllm-project/vllm/issues/50391"
    },
    {
      "label": "vLLM 投机解码接受率指标",
      "url": "https://docs.vllm.ai/en/latest/features/speculative_decoding/acceptance_metrics/"
    },
    {
      "label": "URL 解析及查询参数约定",
      "url": "https://docs.python.org/3/library/urllib.parse.html"
    }
  ],
  "questions": [
    {
      "question": "分布式 Prefill 里 All-Gather 聚合的是什么？换成 Ring 会减少多少通信？",
      "answer": "每卡负责一段 query 时，可沿序列维聚合各卡对应的 K 和 V。若完整 KV 大小为 S，均分 p 份，标准环形 Gather 每卡发约 (p−1)S/p。Ring Attention 如果也遍历所有块，字节量同阶。它能边收边算并减小中间缓冲，收益取决于关键路径上少等了多久。"
    },
    {
      "question": "为什么因果掩码造成负载倾斜？首尾搭配如何实现？",
      "answer": "第 i 个 query 只看前 i+1 个位置，按连续位置平均分卡时，越靠后的卡工作越重。把序列等切成 2p 段，rank r 取段 r 和 2p−1−r，前后两段的可见长度之和接近一致。用全局位置生成 mask，有效长度和 padding 单独处理。"
    },
    {
      "question": "首尾配对会引入额外拷贝，KV Cache 怎么处理？",
      "answer": "预先把每个本地位置映射回全局 token 和物理 slot，尽量在生成 QKV 时就按目标布局写入。需要还原顺序时，可将逆置换融合进输出写回。评测比较最慢 rank 减少的计算时间与额外重排、索引和跨卡流量。"
    },
    {
      "question": "DCP 和 MTP 一起开时，为什么各 rank 的 mask 内容不同？",
      "answer": "DCP 把历史 KV 按位置切成多份，MTP 把一次单行 decode 变成多行候选验证。每一行都要按自己的全局查询位置裁剪本地 KV。可以传每行的有效长度或生成等形状的不同掩码，最后对本地输出做 LSE 加权合并。错误地让所有行共享完整新块会泄露未来 token。"
    },
    {
      "question": "batch=64 已接近饱和，每条再提议 4 个 token，MTP 还有收益吗？",
      "answer": "光草稿就有 256 个待验证位置。若把每条请求额外的一个输入位置一并送入 Target，验证规模可到 64×5=320。比较实际每轮输出除以整轮耗时，计入起草与被拒绝位置的计算。若现有 batch 已接近算力或 KV 容量上限，调短或关闭投机可能更快。"
    },
    {
      "question": "TPOT 和总吞吐怎样同时看？",
      "answer": "TPOT 是 Time Per Output Token。对输出 n>1 个 token 的请求，常用末 token 与首 token 的时差除以 n−1。总吞吐是观察窗口内全部请求产出的 token 数除以墙钟时间。扫并发比较相同延迟预算内的吞吐，流式多 token 同批送出时要分清客户端分块间隔和每 token 平均值。"
    },
    {
      "question": "手撕 URL 解析器，哪些边界最容易写错？",
      "answer": "先确认是否支持相对地址、IPv6、重复参数和空值。先拆出 #fragment，再分 ?query，按协议和 // 识别 authority。解析 host 和端口时注意方括号里的 IPv6 冒号。按原始分隔符拆完再百分号解码，避免把 %26 误当成新的参数。重复 key 可保留为键值对列表。"
    },
    {
      "question": "Python 列表追加写进条件表达式，容易踩什么坑？",
      "answer": "list.append(x) 直接修改列表，返回 None。条件表达式 a if cond else b 只执行选中的分支，短路表达式还可能完全跳过 append。若只想根据条件追加不同值，用 items.append(a if cond else b)，执行次数和返回语义都更清楚。"
    }
  ]
});

interviewRounds.push({
  "id": "feng-sense-infra-1",
  "author": "小冯别放弃",
  "company": "商汤科技",
  "role": "AI Infra",
  "series": "feng-sense",
  "order": 1,
  "title": "一面",
  "keywords": [
    "低比特量化",
    "国产 GPU",
    "P/D 部署",
    "CUDA Graph"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6b1ebe91000000000d004a45"
    },
    {
      "label": "AWQ 论文",
      "url": "https://arxiv.org/abs/2306.00978"
    },
    {
      "label": "Mooncake Transfer Engine 生命周期",
      "url": "https://github.com/kvcache-ai/Mooncake/blob/main/docs/source/api-reference/cpp/transfer-engine.md"
    },
    {
      "label": "TensorFlow 设备插件",
      "url": "https://www.tensorflow.org/install/gpu_plugins"
    },
    {
      "label": "TensorFlow 自定义算子",
      "url": "https://www.tensorflow.org/guide/create_op"
    },
    {
      "label": "FlashInfer Decode 实现",
      "url": "https://github.com/flashinfer-ai/flashinfer/blob/main/flashinfer/decode.py"
    },
    {
      "label": "NCCL 与 CUDA Graph 集体语义",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/usage/cudagraph.html"
    },
    {
      "label": "DistServe 的 P/D 配置",
      "url": "https://arxiv.org/abs/2401.09670"
    },
    {
      "label": "DeepEP 的 dispatch / combine",
      "url": "https://github.com/deepseek-ai/DeepEP"
    },
    {
      "label": "SGLang P/D 分离与引导参数",
      "url": "https://github.com/sgl-project/sglang/blob/main/docs/docs/advanced_features/pd_disaggregation.mdx"
    },
    {
      "label": "vLLM 进程与引擎架构",
      "url": "https://docs.vllm.ai/en/latest/design/arch_overview/"
    },
    {
      "label": "SGLang Radix Cache",
      "url": "https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/mem_cache/radix_cache.py"
    },
    {
      "label": "CUDA 访存与性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    }
  ],
  "questions": [
    {
      "question": "笔记本只有 8 GB 显存，7B 模型能怎么放下？",
      "answer": "只算权重，70 亿参数的 BF16、INT8、INT4 分别约为 14、7、3.5 GB。要给量化 scale、运行时、KV 和工作区留空间，先试硬件能高效执行的 W4A16，控制最大上下文和并发，再量峰值。权重省一半并不意味着激活和 KV 会自动跟着减半。"
    },
    {
      "question": "量化后怎样验精度？只有一个数据集掉十几分，该从哪查？",
      "answer": "先固定原模型、分词模板、推理参数和评分脚本，对失败样本逐条比较输入、截断、模型输出及答案解析。若错误集中在长输入、特定语言或数字，再查校准覆盖和离群激活。用浮点、伪量化、实际 kernel 三条路径对照首个异常层，逐层恢复精度做消融，再用独立数据复核。"
    },
    {
      "question": "Mooncake 用完资源没有释放，怎么定位泄漏？",
      "answer": "按请求 ID 记录块引用、传输批次、内存注册和完成事件。先区分内存池保留的可复用空间与一直在增长的活跃资源。逐一覆盖正常完成、超时、取消和连接中断。确认在途访问已经结束，再按接口约定释放传输批次、解除不再复用的内存注册并归还缓冲。重复压测看活跃计数能否回到稳态。"
    },
    {
      "question": "TensorFlow 适配国产加速卡，除了移植单个 kernel 还需要什么？",
      "answer": "设备层接入设备发现、内存分配、拷贝、流和事件等执行能力。算子层核对注册的设备、dtype、形状推导、梯度和数据布局。先跑小图对齐数值，再查完整模型里的未覆盖算子、CPU 回退和多余跨设备拷贝。训练还要验证集体通信、检查点和长跑稳定性。"
    },
    {
      "question": "长跑中偶发 OOM 或崩溃，怎样缩小范围？",
      "answer": "保存最先异常的 rank、批次、序列长度、峰值内存和最近检查点。活跃显存逐步增长时查张量引用和未释放请求，特定长样本触发时查工作区与激活峰值。对偶发崩溃，先从同一检查点回放触发窗口，再用分段同步和设备错误检查找出更早的失败位置，区分真正的 OOM 与异步执行错误。"
    },
    {
      "question": "FlashInfer 在 CUDA Graph 下卡住，怎么排查？",
      "answer": "固定 batch 形状和真实页表，比较单卡 eager、单卡图回放、多卡 eager 和多卡图回放。确认 wrapper 使用支持图回放的路径，在图外准备计划，保持页表、长度和工作区地址有效，回放前更新内容并做好跨流依赖。若仅多卡卡住，再比对各 rank 的图分桶和 collective 次序。"
    },
    {
      "question": "B300 上服务长输入、短输出的 Agent，怎么定 P/D 配比和 SLO？",
      "answer": "用真实多轮 trace 统计输入输出长度、到达突发和可复用前缀。先量 P 实例在不同命中率下的请求处理率、D 实例在目标 TPOT 下的输出速率，再用请求率和输出 token 率分别估实例数。最后加入 KV 交接和排队，比较满足 P95 TTFT、TPOT 的有效吞吐。缓存命中率会显著改变实际 P 侧工作量。"
    },
    {
      "question": "Prefill 和 Decode 怎么选择 DeepEP 或 NCCL？",
      "answer": "先分清通信目的。MoE 的 token dispatch 和 combine 可以测 DeepEP 的高吞吐与低时延路径，Prefill 通常关注大量 token 的带宽，Decode 更看重小消息时延和尾部。TP 的归约等通用 collective 仍可用 NCCL。P→D 的历史 KV 属于跨实例缓存传输，另看 Connector、链路和布局兼容性。"
    },
    {
      "question": "SGLang 和 vLLM 怎么选，比较哪些机制？",
      "answer": "两者都要做请求调度、连续批处理和前缀复用。SGLang 可沿 Radix Tree 查最长前缀，vLLM 常按带父链的块哈希复用完整页。先查模型、硬件、精度、投机和 P/D 所需功能，再用同一 trace 对齐延迟约束，比较缓存命中、排队、吞吐和故障恢复。框架名本身无法决定结果。"
    },
    {
      "question": "长输入时什么时候优先 PP，什么时候优先 CP？",
      "answer": "PP 按层分配权重与 KV，跨 stage 传激活，适合模型容量紧张且能用多请求或分块填满流水的场景。CP 按上下文分摊注意力和长历史状态，单条超长请求的注意力成为瓶颈时更值得测。PP 要看 stage 失衡，CP 要看 KV 交换或局部结果归并的时延。"
    },
    {
      "question": "Prefill 和 Decode 各盯哪些热点？融合算子的必要条件是什么？",
      "answer": "Prefill 先看大 GEMM、长序列 Attention 和专家 dispatch，Decode 先看读权重、读 KV、小矩阵、采样和同步。融合前确认数据依赖能在同一执行单元或合法同步范围内处理，估算可省的中间读写和启动次数。融合后若寄存器溢出、并行度下降或破坏高效矩阵布局，整体反而可能更慢。"
    }
  ]
});

interviewRounds.push({
  "id": "feng-sense-infra-2",
  "author": "小冯别放弃",
  "role": "AI Infra",
  "company": "商汤科技",
  "series": "feng-sense",
  "title": "二面",
  "order": 2,
  "keywords": [
    "国产 GPU",
    "分级 KV",
    "PD 配比",
    "MoE"
  ],
  "sources": [
    {
      "label": "原帖 · 二面",
      "url": "https://www.xiaohongshu.com/explore/6b1ec07c000000000202c34b"
    },
    {
      "label": "NVIDIA H200 规格",
      "url": "https://www.nvidia.com/en-us/data-center/h200/"
    },
    {
      "label": "DistServe 的 P/D 配置",
      "url": "https://arxiv.org/abs/2401.09670"
    },
    {
      "label": "vLLM NIXL Connector",
      "url": "https://github.com/vllm-project/vllm/blob/main/docs/features/nixl_connector_usage.md"
    },
    {
      "label": "Dynamo 路由策略",
      "url": "https://docs.nvidia.com/dynamo/dev/knowledge-base/modular-components/router/router-design"
    },
    {
      "label": "DeepSeek 专家负载均衡",
      "url": "https://github.com/deepseek-ai/EPLB"
    },
    {
      "label": "vLLM 投机解码接受率指标",
      "url": "https://docs.vllm.ai/en/latest/features/speculative_decoding/acceptance_metrics/"
    },
    {
      "label": "投机采样原理",
      "url": "https://arxiv.org/abs/2211.17192"
    }
  ],
  "questions": [
    {
      "question": "跨 GPU 架构移植一个算子，哪些能复用？性能目标怎么定？",
      "answer": "复用数学定义、测试数据和误差标准。重新检查指令形状、线程组大小、向量对齐、片上存储、同步和库支持。先和目标设备同精度的原生库或已优化实现对照，再看相对理论带宽或算力的利用率。跨代比较要固定 shape、精度和端到端负载。"
    },
    {
      "question": "Agent 能承担多少算子移植工作？",
      "answer": "机械性的 API 替换、生成边界用例、编译和跑基线容易自动化。线程布局、数值容差、架构特化和异常性能回退需要结合硬件证据复核。用固定模型与输入集对比首轮通过率、人工返工时间和最终性能，才能估算节省多少人力。"
    },
    {
      "question": "训练 OOM 和长时间训练失败分别怎么查？",
      "answer": "先定位峰值发生在前向保存激活、反向计算、梯度通信还是优化器更新，再查长序列异常批、临时工作区、张量被持续引用和显存碎片。长跑稳定性还要统计每次失败的 rank、错误栈、卡时、检查点恢复和丢失进度，区分容量超限、通信超时与硬件故障。"
    },
    {
      "question": "优化一个 kernel 后，怎么同时验精度和端到端收益？",
      "answer": "先对照高精度参考实现，覆盖奇数维、极值、非连续输入和真实 dtype。接着按层检查输出，再在代表性任务与长上下文上做回归。若该 kernel 原来占关键路径的比例为 f，提速 s 倍，其他开销不变时整体上限为 1/(1−f+f/s)，最终还要复测 TTFT、TPOT 和吞吐。"
    },
    {
      "question": "单台 H200 服务器能否承担 Decode，怎么算？",
      "answer": "先明确卡数。按 8 张 141 GB H200 粗算共 1128 GB，671B 模型只算 BF16 权重就约 1342 GB，FP8 原始权重约 671 GB。实际还要计入 scale、未量化层、KV、通信缓冲与图捕获等开销，并检查最紧张的单卡。MoE 每 token 激活的参数量不能直接用于估算常驻权重。"
    },
    {
      "question": "多套 P/D 实例如何部署？只有一个 P 节点还有路由价值吗？",
      "answer": "前端先选择可服务的实例组，再根据前缀位置、排队和网络代价安排 P 与 D。P 做输入前向，按 D 的块布局完成 KV 交接，D 继续生成。只有一套 P 时没有 P 副本可选，仍可做本地缓存管理、任务排队和 D 侧容量调度。若一台机器上有多个 P 实例，仍有实例间的选择空间。"
    },
    {
      "question": "Agent 和编程请求很长，三级 KV Cache 怎么分层？",
      "answer": "按具体实现定义层级，例如 GPU 显存、主机内存、远端或磁盘。把高频系统提示和活跃会话留在快层，有复用价值但近期不活跃的块下沉。可用复用概率乘重算成本衡量收益，并扣除写入、拉取、占用和淘汰其他块的成本。全局索引维护位置与版本，实际 KV 放在对应存储层。"
    },
    {
      "question": "只在 L2 或 L3 命中，拉取还是重算？",
      "answer": "比较首 token 关键路径上的增量时间。拉取侧加上排队、建连、有效字节除以可用带宽、格式转换，再减去能被其他计算覆盖的部分。重算侧用本次请求的实际前缀长度和 Prefill 负载估计。若命中位置已失效，回退到仍然可用的最长连续前缀，重新算剩余部分。"
    },
    {
      "question": "P:D=1:2 一定适合长输入、短输出吗？",
      "answer": "先说明数的是实例还是卡。每秒到达 λ 条请求，单个 P 的有效处理率为 μₚ 条/秒，单个 D 的处理率为 μᵈ 个输出 token/秒，平均输出长度为 L。起点是 P≥⌈λ/μₚ⌉、D≥⌈λL/μᵈ⌉。输入输出长度比还要结合缓存命中和两侧硬件差异。把 KV 传输、突发流量和 SLO 余量放回压测后再定配比。"
    },
    {
      "question": "新 MoE 模型只有权重，怎么选并行策略提高单机输出 TPS？",
      "answer": "先按最大层、专家权重和 KV 预算找出可行布局。P 侧压实大批矩阵计算，D 侧重点看权重带宽、KV 读取和小批通信。用最小可行 TP 起步，对照 DP+EP、必要的 DCP 以及合适的 batch 上限。固定 P95 TPOT 再选输出 tokens/s 最高的配置，输入输出比 100:1 本身无法决定最优并行度。"
    },
    {
      "question": "缓存路由已经改善 Prefill，为什么整体吞吐仍可能不变？",
      "answer": "如果 D 队列一直积压，进一步缩短 P 的计算时间主要改善 TTFT。可用释放的卡增加 D 副本，或在 P 侧做限流与 KV 传输流水，避免 D 端突发等待。集群层要观察 P/D 队列、网络等待、各 DP 副本负载和实际满足延迟约束的吞吐。"
    },
    {
      "question": "复制热点专家和消除 MoE 气泡怎么权衡？",
      "answer": "先量各层每专家 token 数、最长 rank 的 dispatch、计算和 combine 耗时。持续热点可增加专家副本并把请求按负载分流，代价是副本显存、权重迁移和路由更新。短时抖动可先做跨微批通算重叠，验证最慢 rank 缩短的时间是否足以覆盖额外开销。"
    },
    {
      "question": "提议 5 个草稿，平均只接受 1 个多，怎样定位？特殊 token 能直接放行吗？",
      "answer": "先把接受的草稿数和含 Target 补出 token 的每轮总产出分开。按任务和位置看首位接受率、条件接受率，核对分词、特征层、位置偏移、采样参数与特殊 token 的映射。可在结构化边界缩短或暂停草稿，已知的控制序列也应遵守当前约束和 Target 的验证语义。以整轮耗时除以实际产出判断是否继续投机。"
    }
  ]
});

interviewRounds.push({
  "id": "feng-sense-infra-3",
  "author": "小冯别放弃",
  "role": "AI Infra",
  "company": "商汤科技",
  "series": "feng-sense",
  "title": "三面",
  "order": 3,
  "keywords": [
    "量化对齐",
    "算子融合",
    "实验设计",
    "视频推理"
  ],
  "sources": [
    {
      "label": "原帖 · 三面",
      "url": "https://www.xiaohongshu.com/explore/6b1ec220000000000401e517"
    },
    {
      "label": "CUDA 访存与性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "FastVideo 项目",
      "url": "https://github.com/hao-ai-lab/FastVideo"
    },
    {
      "label": "FlashAttention",
      "url": "https://arxiv.org/abs/2205.14135"
    }
  ],
  "questions": [
    {
      "question": "量化后精度对不齐，怎么判断误差出在量化工具还是推理 kernel？",
      "answer": "固定同一批输入、分词和基线权重，依次比较浮点参考、伪量化、真实量化 kernel。伪量化已偏离时先看校准数据、分组、裁剪和敏感层。只有真实 kernel 偏离时，查打包顺序、scale 的乘除方向、零点、累加精度和尾块索引。再对首个异常层做最小化复现。"
    },
    {
      "question": "怎样判断一个推理优化长期值得做？",
      "answer": "先看它覆盖多少真实流量、占关键路径多少、会不会被新模型或硬件改变。用同质量、同 SLO 下每百万输出 token 成本，以及长尾请求的成功率、吞吐和运维复杂度评价。若能跨多个模型复用并减少资源瓶颈，长期价值通常高于只加速稀有 shape 的专用分支。"
    },
    {
      "question": "怎么挑出值得融合的算子？",
      "answer": "找相邻、读写同一中间张量且依赖局部的操作，估算省掉的 HBM 往返和 kernel 启动。再检查中间结果是否被别处复用，融合会不会增大寄存器压力、破坏 Tensor Core 的高效布局或引入整块同步。先测 kernel，再按业务 shape 的频率统计端到端收益。"
    },
    {
      "question": "把选方向和跑实验交给 Agent，会有哪些误判？",
      "answer": "Agent 可能更改基线、只测最有利的 shape、遗漏异步同步或用放宽误差阈值换性能。把验收脚本、基线版本、数据集、允许改动的范围和失败条件写清，保留原始日志和对照结果。让独立用例检查语义，再由人工结合 profile 验证加速来自哪一段。"
    },
    {
      "question": "文生视频推理如何分阶段做优化？",
      "answer": "分别测文本编码、重复去噪的 DiT 和 VAE 解码。高分辨率与长视频会增加时空 token，先看 Attention、FFN、KV 或中间激活谁占主导。可试优化 Attention kernel、并行切分序列、VAE 分块和减少去噪步数。跨步复用或蒸馏需要另测时序一致性、细节质量和提示词遵循度。"
    }
  ]
});

interviewRounds.push({
  "id": "feng-xiwang-infra-1",
  "author": "小冯别放弃",
  "company": "曦望",
  "role": "AI Infra",
  "series": "feng-xiwang",
  "order": 1,
  "title": "一面",
  "keywords": [
    "训推一致性",
    "Router Replay",
    "PPO",
    "分布式排障"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6aa8ada70000000011032fe1"
    },
    {
      "label": "Rollout Routing Replay 论文",
      "url": "https://arxiv.org/abs/2510.11370"
    },
    {
      "label": "verl 的路由记录与回放",
      "url": "https://github.com/verl-project/verl/blob/main/verl/utils/megatron/router_replay_utils.py"
    },
    {
      "label": "PPO 论文",
      "url": "https://arxiv.org/abs/1707.06347"
    },
    {
      "label": "TRL 的语言模型 PPO 训练流程",
      "url": "https://huggingface.co/docs/trl/main/ppo_trainer"
    },
    {
      "label": "NCCL 与 CUDA Graph 集体语义",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/usage/cudagraph.html"
    },
    {
      "label": "cuBLAS 可复现性与计算配置",
      "url": "https://docs.nvidia.com/cuda/cublas/index.html"
    }
  ],
  "questions": [
    {
      "question": "RL 训练里什么是训推不一致？怎么和正常的策略更新区分？",
      "answer": "固定同一份权重、相同 token 序列、位置和 mask，在 rollout 引擎与训练引擎上算同一动作的 log-prob。理论上应接近，差异可能来自算子、并行布局、精度或路由。若权重已经更新，新旧策略本来就可能不同，所以比较前要先对齐权重版本与 log-prob 口径。"
    },
    {
      "question": "为什么 Router 的微小浮点误差会让最终输出变化很大？",
      "answer": "当第 k 名和第 k+1 名的分数很接近，归约次序或低精度舍入的微小差异就可能交换两者。Top-k 是离散选择，换专家后执行的是另一组 FFN，偏差会继续影响后续层。定位时同时看分数间隔、专家集合一致率和首个明显偏离的隐藏状态。"
    },
    {
      "question": "为什么用 rollout 的路由回放？它能解决哪些偏差？",
      "answer": "采样 token 来自 rollout 实际经过的专家路径。训练侧重算旧策略概率时回放同一路径，可以隔离路由切换带来的误差。通常记录专家 ID，在指定位置强制选择这些专家，再依据训练端当前 logits 计算所选门控权重。仍需检查权重版本、采样处理、精度和重排是否一致。"
    },
    {
      "question": "路由轨迹怎么存、压缩和还原？",
      "answer": "按样本、有效 token 的原顺序、MoE 层、top-k 槽记录逻辑专家 ID，附长度边界和模型版本。256 个专家编号 0～255 时，每个 ID 可用 1 字节，额外的无效标记可另存 mask。去掉 padding 后按有效长度打包，回放时按训练端 packing、切分和位置恢复。末个刚生成的 token 若没再进前向，就没有自己的路由记录。"
    },
    {
      "question": "reward、KL、ratio 同时异常，如何定位到哪个算子开始偏离？",
      "answer": "先在固定样本上复核奖励解析、有效 token mask 和旧策略版本。PPO ratio 为 exp(logπ新−logπ旧)，要分别看两个 log-prob 和极端分位。若同版本的重算已经偏离，沿层比较 hidden、router logits、Top-k、专家输出和最终 logits，逐段切换到高精度或确定性实现，找出首个可复现差异。"
    },
    {
      "question": "step time 突然拉长时，怎么从训练轮次下钻到算子？",
      "answer": "给 rollout、奖励、重算、反向、优化器和权重同步分别打点，对齐各 rank 最慢的阶段和输入长度。先确认是否是样本长度或专家负载变了，再查时间线上的空洞、通信等待和 kernel 延迟。最后用同一 shape 重放可疑算子，并验证它对整步关键路径的贡献。"
    },
    {
      "question": "偶发分布式 hang 怎样留证并复现？",
      "answer": "保留每个 rank 最近完成的 step、微批、collective 序号、张量大小和设备完成事件。若某个 rank 更早报错，其他 rank 的等待往往只是结果。用相同样本和并行拓扑缩小到最少层数，再逐项关闭重叠、图回放或路由重排。用超时和循环回归验证，单次跑通无法覆盖时序问题。"
    }
  ]
});

interviewRounds.push({
  "id": "feng-xiwang-infra-3",
  "author": "小冯别放弃",
  "role": "AI Infra",
  "company": "曦望",
  "series": "feng-xiwang",
  "title": "三面",
  "order": 3,
  "keywords": [
    "CUDA 手写",
    "反量化",
    "RMSNorm",
    "Warp 归约"
  ],
  "sources": [
    {
      "label": "原帖 · 三面（作者标注含 AI 生成内容）",
      "url": "https://www.xiaohongshu.com/explore/6adf7a6a0000000014029934"
    },
    {
      "label": "RMSNorm 论文",
      "url": "https://arxiv.org/abs/1910.07467"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    },
    {
      "label": "NVIDIA Warp 通信原语",
      "url": "https://developer.nvidia.com/blog/using-cuda-warp-level-primitives/"
    },
    {
      "label": "CUDA 访存与性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    }
  ],
  "questions": [
    {
      "question": "怎样把一行的反量化、平方和归约和 RMS 归一化融合起来？",
      "answer": "以每行一个 scale 的对称量化为例，先用 FP32 得到 xⱼ=s·qⱼ，再归约得到 Σxⱼ²，算 inv=rsqrt(Σxⱼ²/N+ε)，最后输出 γⱼ·xⱼ·inv。若有零点，先减零点再乘 scale。若各组 scale 不同，平方和也必须反映每组的实际缩放。",
      "example": {
        "text": "假设每个 Block 管一行，block_sum 会将归约结果广播给所有线程。给定任意列数，越界线程贡献 0，仍参与归约与同步。",
        "code": {
          "caption": "反量化融合 RMSNorm 的前向伪代码",
          "text": "row = blockIdx.x\ncols = range(threadIdx.x, N, blockDim.x)\nss = 0.0\nfor j in cols:\n    x = float(q[row, j]) * scale[row]\n    ss += x * x\ninv = rsqrt(block_sum(ss) / N + eps)\nfor j in cols:\n    x = float(q[row, j]) * scale[row]\n    y[row, j] = cast_out(x * inv * gamma[j])"
        }
      }
    },
    {
      "question": "行、Block、Warp 和 thread 怎么一一对应？block size 怎么传？",
      "answer": "一块一行时，grid.x 等于行数，block.x 是每块的线程数。线程 t 负责列 t、t+blockDim.x 等，行首指针用实际 row stride 定位。模板块大小、启动参数和共享内存容量必须一致。若改成一 Warp 一行，行号应为 blockIdx.x×每块 Warp 数+块内 Warp 编号。"
    },
    {
      "question": "每个线程开一个长度等于 block size 的局部数组会怎样？",
      "answer": "每线程私有数组会把存储需求放大到整个 Block。较大的数组或动态索引容易被编译器放入 local memory，寄存器压力还会降低可驻留 Warp 数。可只保留本线程的一小段数据，或先归约再重读输入，用实际 local load/store、占用率和带宽判断取舍。"
    },
    {
      "question": "跨 Warp 的平方和怎么归约，__syncthreads 放在哪里？",
      "answer": "每个 Warp 先用 shuffle 规约自己的部分和，lane 0 将结果写入 shared memory。全块同步后第一个 Warp 读取各 Warp 的结果并规约，写回总和或倒均方根。全块再同步后所有线程才能读它。屏障必须由整块一致到达，尾列越界用零贡献处理。"
    },
    {
      "question": "怎样从索引判断访存是否合并？",
      "answer": "看同一条 load 指令中相邻 lane 实际访问的地址。行连续存储时，base+row×stride+lane 对应连续列，跨迭代每次加 blockDim.x。向量化前检查行首对齐和尾部长度。若相邻线程跨越很大的行跨度，会产生更多访问事务。"
    },
    {
      "question": "列数 N=256 时可以怎样优化？",
      "answer": "可试每个 Warp 处理一行，每个 lane 处理 8 个元素，先把局部数据留在寄存器，Warp 内完成平方和及结果广播。一个 Block 同时处理多行，减少 shared memory 和跨 Warp 同步。行数很少或寄存器压力大时再对照 128 或 256 线程一行的方案。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-kimi-infra-1",
  "author": "momo（薄肌早睡中）",
  "role": "算子 Infra",
  "company": "Kimi",
  "series": "momo-kimi",
  "title": "一面",
  "order": 1,
  "keywords": [
    "DeepEP",
    "混合精度",
    "分组 GEMM",
    "上下文并行"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6abe3c67000000001802a6f0"
    },
    {
      "label": "DeepEP 早期双路径实现",
      "url": "https://github.com/deepseek-ai/DeepEP/tree/7b0c25f864cc7a2d95d7e3c3c2b7c13b22116063"
    },
    {
      "label": "DeepGEMM 分组布局",
      "url": "https://github.com/deepseek-ai/DeepGEMM"
    },
    {
      "label": "DeepSpeed Ulysses",
      "url": "https://arxiv.org/abs/2309.14509"
    },
    {
      "label": "Ring Attention",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "vLLM DCP 合并代码",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/attention/ops/dcp.py"
    },
    {
      "label": "CUTLASS SM100 编程指南",
      "url": "https://docs.nvidia.com/cutlass/4.5.2/media/docs/pythonDSL/mma_docs/tcgen05_programming.html"
    },
    {
      "label": "NVIDIA PTX ISA",
      "url": "https://docs.nvidia.com/cuda/parallel-thread-execution/"
    },
    {
      "label": "Transformer Engine 低精度格式",
      "url": "https://docs.nvidia.com/deeplearning/transformer-engine-releases/release-2.16/user-guide/examples/fp8_primer.html"
    },
    {
      "label": "OCP MX 格式规范",
      "url": "https://www.opencompute.org/documents/ocp-microscaling-formats-mx-v1-0-spec-final-pdf"
    }
  ],
  "questions": [
    {
      "question": "DeepEP 的 Normal 和 Low-Latency 两条路径各适合什么负载？",
      "answer": "以早期 DeepEP 接口为例，Normal 面向训练和大批量 Prefill，先根据 top-k 生成发送布局，跨机可通过 RDMA 与节点内 NVLink 分级转发，重点是带宽。Low-Latency 面向小批量 Decode，按专家预留接收空间，减少动态分配和握手，可将发送、接收等待拆开与计算重叠。预留空间会放大峰值显存。"
    },
    {
      "question": "同一个 token 命中同卡多个专家时，怎么去重？如何减少 D2H 同步？",
      "answer": "例如 4 个目标专家只分布在 2 个 rank 上，按目标 rank 去重的路径只需发送 2 份 hidden state。目的端保留专家 ID、权重和原位置，再展开到各专家。Combine 必须完整计入每条路由的贡献。\n\n动态接收数量若先拷到 CPU 再定 shape，会让主机等 GPU。可按安全上界预分配，真实计数留在设备端，后续 masked GEMM 只处理有效行。溢出时要有分批或回退路径。"
    },
    {
      "question": "Ulysses 和 Ring Attention 怎么切长序列？",
      "answer": "Ulysses 用 All-to-All 把局部序列、全头布局重排成完整序列、局部头，做完 Attention 再反向重排。可切分的头数和整除关系约束并行度，GQA 还要处理 KV 头少的问题。Ring 固定本地 Q，轮转 KV 并在线合并结果，适合头数限制明显或长块能覆盖通信的场景。"
    },
    {
      "question": "DCP 为什么先收集 Q？各卡返回的 O 和 LSE 怎么拼？",
      "answer": "历史 KV 按位置分布，Decode 的新增 Q 很短。在 vLLM 常见路径中，组内沿头维 All-Gather Q，各卡只读自己的 KV。得到归一化输出 Oᵢ 和局部 LSEᵢ 后，先汇集 LSE，令 L=logsumexp(LSEᵢ)，再给 Oᵢ 乘 exp(LSEᵢ−L)。最后 Reduce-Scatter 求和，把输出按头送回。没有可见 KV 的分片权重取零。"
    },
    {
      "question": "Online Softmax 为什么只扫一遍分块就能得到正确的 Attention？",
      "answer": "每行维护最大值 m、指数和 l、未归一化的加权向量 u。合并一个分块时，取两边最大值 m′，旧状态乘 exp(m−m′)，新块也按 m′ 算指数和与加权和，再相加。最后返回 u/l。单独输出完整 softmax 向量时，一般还要重读输入或保留每个元素，才能用最终分母归一化。"
    },
    {
      "question": "Ampere、Hopper、Blackwell 的 MMA 和搬运分别怎么变？",
      "answer": "A100 常用 warp 级 mma.sync，线程用 cp.async 发起 Global 到 Shared 的小块异步复制。H100 加入 TMA 多维整块搬运，4 个 warp 组成 warpgroup 发射 WGMMA，累加器在寄存器里。数据中心 Blackwell SM100 的 tcgen05.mma 允许一个线程发起，累加器驻留 TMEM。各代都需要显式协调数据就绪和缓冲复用。"
    },
    {
      "question": "TMA 和 cp.async 怎么选？",
      "answer": "cp.async 由线程提供每笔地址，适合小块或地址模式较不规则的复制。TMA 借助 tensor map 和 tile 坐标，由少数线程发起多维批量搬运，用 mbarrier 通知完成。规则大块能摊薄设置和地址计算，小块或难以描述的布局要比较描述符维护与同步成本。"
    },
    {
      "question": "Blackwell 的 TMEM 流水怎么调 stage 数？Persistent Kernel 有何作用？",
      "answer": "A/B 输入常用多级 Shared Memory 缓冲，累加器的 TMEM 也有独立生命周期。增加输入 stage 可以多预取几块，却要额外占用 SMEM。并行推进主循环和 epilogue 还可能要求更多 TMEM 列。逐档检查等待、驻留 CTA、寄存器溢出和尾波，再选最快配置。\n\nPersistent Kernel 让少量常驻 CTA 循环领取新 tile，缓解任务长短不一和尾波空闲。它仍受资源占用和任务队列开销约束。"
    },
    {
      "question": "Grouped GEMM 的 contiguous 和 masked 布局怎么调度 Tile？",
      "answer": "以 MoE 前向为例，专家通常共享 N、K，变化的是各专家收到的 M。Contiguous 把 token 按专家排序后拼起来，按内核要求对齐专家段，通过分段索引把输出 tile 映射到专家。Masked 为各专家预留固定容量，在设备端读取有效行数，跳过无效 tile 并屏蔽尾行，适合希望复用 CUDA Graph 的 Decode。"
    },
    {
      "question": "MXFP8 与一般分块 FP8 的区别是什么？",
      "answer": "MXFP8 规定沿缩放方向每 32 个元素共享一个 E8M0 的幂次 scale。其他分块 FP8 实现可以选每 128 个元素或 128×128 权重块等粒度，scale 类型和布局也依内核而定。转置会改变分组关系，不能只转置量化值就假定原 scale 可复用。实际比较误差、scale 读写和 GEMM 路径。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-baidu-infra-1",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "百度",
  "series": "momo-baidu",
  "title": "一面",
  "order": 1,
  "keywords": [
    "视频 DiT",
    "模型并行",
    "前缀缓存",
    "Roofline"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6abf5b2f0000000015011d00"
    },
    {
      "label": "DiT 论文",
      "url": "https://arxiv.org/abs/2212.09748"
    },
    {
      "label": "PipeFusion",
      "url": "https://arxiv.org/abs/2405.14430"
    },
    {
      "label": "Megatron 并行策略",
      "url": "https://docs.nvidia.com/megatron-core/developer-guide/latest/user-guide/parallelism-guide.html"
    },
    {
      "label": "vLLM 上下文并行",
      "url": "https://docs.vllm.ai/en/latest/serving/context_parallel_deployment/"
    },
    {
      "label": "PagedAttention 论文",
      "url": "https://arxiv.org/abs/2309.06180"
    },
    {
      "label": "vLLM 自动前缀缓存",
      "url": "https://docs.vllm.ai/en/latest/design/prefix_caching/"
    },
    {
      "label": "Transformer Engine 低精度格式",
      "url": "https://docs.nvidia.com/deeplearning/transformer-engine-releases/release-2.16/user-guide/examples/fp8_primer.html"
    },
    {
      "label": "OCP MX 格式规范",
      "url": "https://www.opencompute.org/documents/ocp-microscaling-formats-mx-v1-0-spec-final-pdf"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "视频 DiT 和自回归 LLM 各该优先优化哪里？",
      "answer": "视频 DiT 将时空 latent 切成 patch，常在每个去噪步更新整批 token。先看长序列 Attention、大 GEMM、跨卡重排及 VAE 编解码。减少采样步数或跨步复用特征属于质量敏感的优化，要重新测生成质量。LLM 可以复用已确认前缀的 KV，长 Prefill 看计算效率，低并发 Decode 重点看权重和 KV 带宽。"
    },
    {
      "question": "TP、SP、CP、EP、DP 分别按什么切？代价发生在哪里？",
      "answer": "TP 切层内矩阵与头，行切投影后需要归约部分和。Megatron 式 SP 把归一化等操作的激活按序列分片，配合 TP 使用 All-Gather/Reduce-Scatter。CP 切同一序列的上下文，Attention 要跨卡获取 KV 或合并局部结果。EP 按专家放置，路由和回收常用 All-to-All。服务 DP 复制逻辑模型、分请求，训练 DDP 还要同步梯度。"
    },
    {
      "question": "Prefill 和 Decode 怎么分别做上下文并行？",
      "answer": "Prefill 有大量 query，可以切 query 位置，先收集 KV 或沿环边算边传，按可见历史长度均衡工作。Decode 每条请求通常只多一个 query，适合把长历史 KV 分片，交换短 Q 并用局部 LSE 合并输出。前者看 TTFT，后者看 TPOT、KV 容量与并发收益。"
    },
    {
      "question": "PagedAttention 和 Prefix Cache 是怎么配合的？",
      "answer": "PagedAttention 通过块表将连续逻辑 token 映射到离散 KV 页，按需分配。前缀缓存根据前序块哈希和本块 token 等信息查找可复用的最长前缀。命中就增加块引用，只做未命中后缀的前向。新 query 仍要读命中部分的历史 KV，缓存命中主要节省重复 Prefill。"
    },
    {
      "question": "NVFP4、MXFP4 与 Blockwise FP8 量化收益怎么估？",
      "answer": "典型 MXFP4 每 32 个 E2M1 数共享一个 E8M0 scale，约 4.25 bit/值。NVFP4 常按 16 个数共享一个 E4M3 scale，外加 tensor 级 FP32 scale，约 4.5 bit/值加少量全局开销。分块 FP8 每值先占 8 bit，再计 scale。\n\n先看目标内核能否直接使用这些布局。带宽受限时按实际读写字节估上限，算力受限时看低精度矩阵指令吞吐。端到端还有量化、重排、Attention、通信等成本。"
    },
    {
      "question": "用 Roofline 怎么区分 HBM、Shared Memory 和算力瓶颈？",
      "answer": "每一层内存都可以算算术强度 AI=有效 FLOPs/该层实测字节数。算子吞吐上界受峰值算力、HBM 带宽×AI_HBM、SMEM 带宽×AI_SMEM 中最小项限制。HBM 忙时优先减少中间结果落地和重复读。SMEM 忙时检查 bank conflict、数据布局和寄存器复用。若都离上限很远，查依赖、占用率与调度。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-thead-infra-1",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "平头哥",
  "series": "momo-thead",
  "title": "一面",
  "order": 1,
  "keywords": [
    "MoE 通信",
    "FlashAttention-3",
    "矩阵转置"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6ad78142000000003100474a"
    },
    {
      "label": "DeepEP 通信库",
      "url": "https://github.com/deepseek-ai/DeepEP"
    },
    {
      "label": "vLLM MoE 调度实现",
      "url": "https://docs.vllm.ai/en/stable/api/vllm/model_executor/layers/fused_moe/runner/moe_runner/"
    },
    {
      "label": "FlashAttention-3",
      "url": "https://arxiv.org/abs/2407.08608"
    },
    {
      "label": "CUDA 最佳实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "NVIDIA 共享内存转置示例",
      "url": "https://developer.nvidia.com/blog/efficient-matrix-transpose-cuda-cc/"
    },
    {
      "label": "CUDA 异步复制与 Swizzle",
      "url": "https://docs.nvidia.com/cuda/archive/13.4.3/cuda-programming-guide/04-special-topics/async-copies.html"
    }
  ],
  "questions": [
    {
      "question": "MoE 能把 Dispatch 和共享专家计算重叠吗？",
      "answer": "共享专家通常直接处理本地 token，路由专家要先完成分发。可以在路由结果就绪后发起 Dispatch，在独立流里对原始输入执行共享专家，再按事件依赖启动路由专家计算，最后等两路结果就绪再合并。若共享专家也跨卡切分，要把它自己的 collective 算进关键路径。"
    },
    {
      "question": "Down Projection 怎么按 hidden 维切块，提前开始 Combine？",
      "answer": "设每个专家的 down 输出为 [T,H]。沿输出列 H 分成几段，某一段算完且相关局部归约完成后，就可以把这一段按 token 的路由信息送回，同时计算下一段。目的端按相同列区间累加各专家的加权贡献。\n\n若切的是 GEMM 的归约维 K，得到的只是部分和，仍需归约。分块太细会让小消息启动、同步和小 GEMM 降效压过重叠收益。"
    },
    {
      "question": "通信 kernel 的 warp 数越多，重叠效果越好吗？",
      "answer": "先固定一次真实 MoE 层的 token 分布，分别测通信、GEMM 和并发后的总耗时。增加 warp 能提高并发搬运和链路利用率，也可能占满寄存器、SM 驻留槽位或 HBM 带宽，拖慢 GEMM。扫通信 CTA 数和每 CTA 的 warp 数，优先选择端到端最短且慢 rank 等待较小的配置。"
    },
    {
      "question": "只有 CP、没有 DP，为什么还可能需要 EP Dispatch？",
      "answer": "CP 切的是序列位置，EP 切的是专家。即使整个批次只有一条请求，某个 CP rank 的 token 仍可能命中其他 rank 持有的专家，因此要把激活送过去，并把输出按原位置合并。若每卡具备所有所需专家的完整副本，才可以走本地专家计算。"
    },
    {
      "question": "FA3 如何重叠 GEMM 和 Softmax？为什么逐元素算子也可能限制性能？",
      "answer": "当前块 QKᵀ 就绪后，CUDA Core 和特殊函数单元做行归约、exp 与重标定，同时让 Tensor Core 对另一块执行独立 MMA。用 TMA 预取下一块 K/V，用事件和 barrier 保证各阶段读写顺序。\n\nGEMM 可通过 tile 复用数据、获得高算术强度。逐元素操作常受带宽或特殊函数吞吐限制，Softmax 还有行归约依赖。比较实际时间线中的未重叠部分，不能只按 FLOPs 占比判断。"
    },
    {
      "question": "手撕代码 · 如何用 Shared Memory 实现矩阵转置，同时避免 Bank Conflict？",
      "answer": "让一个 CTA 处理 32×32 个 FP32 元素，先沿连续列合并读，再交换块坐标和块内行列，沿目标连续列合并写。读写之间做 CTA 同步。共享数组加一列后，相邻行间隔 33 个 word，转置按列读时会落到不同的 bank。",
      "example": {
        "text": "下面用 32×8 个线程，各自处理 4 行。边界判断放在读写处，所有线程都经过同步。也可以用一致的 XOR 映射打散 bank。",
        "code": {
          "caption": "矩阵转置的 CUDA 风格伪代码",
          "text": "shared float tile[32][33]\nx, y = threadIdx.x, threadIdx.y\nbx, by = 32*blockIdx.x, 32*blockIdx.y\nfor j in [0, 8, 16, 24]:\n    if by+y+j < H and bx+x < W:\n        tile[y+j][x] = A[by+y+j][bx+x]\n__syncthreads()\nfor j in [0, 8, 16, 24]:\n    if bx+y+j < W and by+x < H:\n        B[bx+y+j][by+x] = tile[x][y+j]"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "momo-thead-infra-2",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "平头哥",
  "series": "momo-thead",
  "title": "二面",
  "order": 2,
  "keywords": [
    "Blackwell",
    "GEMM",
    "性能分析",
    "并发"
  ],
  "sources": [
    {
      "label": "原帖 · 二面",
      "url": "https://www.xiaohongshu.com/explore/6ad781ae000000003003cd55"
    },
    {
      "label": "CUTLASS SM100 编程指南",
      "url": "https://docs.nvidia.com/cutlass/4.5.2/media/docs/pythonDSL/mma_docs/tcgen05_programming.html"
    },
    {
      "label": "Blackwell 调优指南",
      "url": "https://docs.nvidia.com/cuda/blackwell-tuning-guide/index.html"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    },
    {
      "label": "NVIDIA 矩阵乘性能指南",
      "url": "https://docs.nvidia.com/deeplearning/performance/dl-performance-matrix-multiplication/index.html"
    },
    {
      "label": "Transformer Engine 低精度格式",
      "url": "https://docs.nvidia.com/deeplearning/transformer-engine-releases/release-2.16/user-guide/examples/fp8_primer.html"
    },
    {
      "label": "CUDA 最佳实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    }
  ],
  "questions": [
    {
      "question": "Blackwell SM100 上一次 GEMM 的流水是怎样的？",
      "answer": "常见路径由 TMA 把 A/B tile 搬入多级 SMEM 缓冲，MMA warp 等待输入就绪，用选出的线程发射 tcgen05.mma，部分和留在 TMEM。完成信号到达后，epilogue 用 tcgen05.ld 读出累加器，完成缩放、偏置、类型转换和写回。各阶段要分别控制可读与可覆盖时刻。"
    },
    {
      "question": "同一套 GEMM 从 BF16 改成 FP8，瓶颈怎么变？",
      "answer": "输入元素字节数减半，原生 FP8 矩阵指令也可能有更高峰值，但要额外处理缩放、量化与布局。若两端仍写 BF16，输出流量并未减半。先比较相同 M/N/K 下的实际时间，再看 TMA、MMA、非矩阵运算与 epilogue 哪段成为最长路径。"
    },
    {
      "question": "Kernel launch 延迟和尾波空闲分别怎么看？",
      "answer": "在 Nsight Systems 对齐 CPU 发射、GPU 排队和执行区间。主机提交不及时会在 GPU 时间线上留下空洞。若前序 kernel 仍在执行，排队长未必是损失。尾波空闲来自最后一批 CTA 填不满所有 SM。比如每波能放 100 个等时 CTA，101 个 CTA 理想利用率仅约 101/200。可以改 tile、分 K 或用持久化调度改善。"
    },
    {
      "question": "双 SM 的 2-CTA MMA 如何协作？什么情况会亏？",
      "answer": "在 SM100 的协作路径里，一对同 cluster 的 CTA 共同负责一个更大的 MMA tile，按指令布局分担矩阵装载和累加器存储，由指定线程发起协同运算。更大的 tile 可让输入跨两个 SM 复用。小矩阵、边界 padding 明显或 cluster 资源限制并发时，协同与同步成本可能抵消收益。"
    },
    {
      "question": "GEMM 达到理论峰值的 80%，剩下的 20% 从哪里找？",
      "answer": "先按 2MNK/耗时核对分子，分母要匹配精度、稀疏模式、设备数量和实际运行频率。再用同形状 cuBLASLt 或 CUTLASS 对照可达上界。区分首尾填排、边界 tile、输入等待、寄存器溢出、SMEM 冲突、Tensor Core 发射间隙和写回。\n\n用去掉 epilogue、改变缓存冷热、换 tile 和 stage 的单变量实验归因。即使能从 80% 提到 100%，吞吐也只会增加 25%，耗时减少 20%。"
    },
    {
      "question": "两个 Stream 一定能并发吗？怎么验证并发对整体有利？",
      "answer": "独立 stream 允许并行，实际还要看数据依赖、隐式同步、SM 资源和带宽。用事件表达必要依赖，复制与计算重叠时检查异步拷贝能力及锁页主机内存。比较串行和并发下从共同起点到两条流都完成的总时间，再查看是否因带宽竞争拉长各自 kernel。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-minimax-infra-1",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "MiniMax",
  "series": "momo-minimax",
  "title": "一面",
  "order": 1,
  "keywords": [
    "性能建模",
    "误差归因",
    "DFS"
  ],
  "sources": [
    {
      "label": "原帖 · 一至三面合篇",
      "url": "https://www.xiaohongshu.com/explore/6ad87988000000002a0300ce"
    },
    {
      "label": "Vidur 推理性能建模",
      "url": "https://arxiv.org/abs/2405.05465"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    },
    {
      "label": "NVIDIA 矩阵乘性能指南",
      "url": "https://docs.nvidia.com/deeplearning/performance/dl-performance-matrix-multiplication/index.html"
    }
  ],
  "questions": [
    {
      "question": "怎么建立推理性能模型，从一个算子估算到整次请求？",
      "answer": "按模型结构和实际 shape 拆出线性层、Attention、采样、通信及缓存动作。先用 max(FLOPs/算力，字节数/带宽) 估理想耗时，再用 microbenchmark 拟合不同形状和精度的有效效率。按依赖和可重叠区间组合成一步，再在请求 trace 上模拟排队、组批与逐次 Decode。"
    },
    {
      "question": "预测时延和实测不一致，怎样定位第一处偏差？",
      "answer": "固定设备、精度、并行度、输入长度与冷热缓存，确认计时包含的区间一致。逐层对齐预测和 trace，先看差值最大的关键路径，再查实际 kernel、padding、访存流量和同步。若单步模型准确但尾延迟偏大，通常要回查到达过程、组批、长尾请求与调度假设。用留出的形状和流量验证修正结果。"
    },
    {
      "question": "手撕代码 · 网格中如何用 DFS 统计岛屿？",
      "answer": "按上下左右连通，扫描每个格子，遇到未访问的陆地就把答案加一，立即标记并压栈。反复弹出坐标，把边界内尚未访问的陆地邻居标记后压栈，直到当前连通块清空。空网格返回 0。m×n 网格时间 O(mn)，最坏辅助空间 O(mn)。显式栈能避开长蛇形岛屿的递归深度限制。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-minimax-infra-2",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "MiniMax",
  "series": "momo-minimax",
  "title": "二面",
  "order": 2,
  "keywords": [
    "闭环负载",
    "批调度",
    "CP 与 DP"
  ],
  "sources": [
    {
      "label": "原帖 · 一至三面合篇",
      "url": "https://www.xiaohongshu.com/explore/6ad87988000000002a0300ce"
    },
    {
      "label": "Sarathi-Serve 分块调度",
      "url": "https://arxiv.org/abs/2403.02310"
    },
    {
      "label": "vLLM 上下文并行",
      "url": "https://docs.vllm.ai/en/latest/serving/context_parallel_deployment/"
    },
    {
      "label": "Vidur 推理性能建模",
      "url": "https://arxiv.org/abs/2405.05465"
    }
  ],
  "questions": [
    {
      "question": "多个沙盒必须完成当前任务才能发下一次请求，怎样最小化全部完工时间？",
      "answer": "这是闭环负载，单个请求的完成会解锁外部任务或下一段 Prefill。目标是最后一个沙盒的完成时间。把推理轮次、工具等待和后续请求建成依赖链，优先避免最长剩余链条被饿死，同时让有机会尽快结束的请求释放新工作，填满后面的 GPU 空档。"
    },
    {
      "question": "严格 Decode 优先为什么可能让总完工时间变差？",
      "answer": "长生成持续占用预算时，新沙盒的 Prefill 一直排队，后面的工作也迟迟无法启动。等这些 Decode 一起结束，GPU 又可能因工具执行尚未完成而空闲。可以给 Prefill 预留动态 token 预算，与 Decode 混批，并限制单轮长输入对流式输出的阻塞。"
    },
    {
      "question": "如何按历史进度和生成速度选请求，尽早释放下一轮 Prefill？",
      "answer": "用近期每秒输出、已生成长度、历史长度分布和剩余轮次估计各沙盒的剩余工时。优先照顾落后且剩余链长的沙盒，同时选部分接近完成、能迅速触发下一轮的请求。保留等待时间加权，防止长任务长期排队。生成长度未知时持续更新估计，用 trace 对比全部完工时间和 GPU 空闲比例。"
    },
    {
      "question": "这个场景何时增大 CP，何时增大 DP？",
      "answer": "若很多独立沙盒能持续供给短请求，且单副本能放下模型和 KV，多副本分流通常更直接。若少数关键请求的长上下文卡住单卡容量或首 token 时间，可用 CP 分摊同一请求。比较固定卡数下单条关键链缩短的时间和少开副本造成的排队损失。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-minimax-infra-3",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "MiniMax",
  "series": "momo-minimax",
  "title": "三面",
  "order": 3,
  "keywords": [
    "NVLink",
    "并行选型",
    "算子上限",
    "AI 辅助研发"
  ],
  "sources": [
    {
      "label": "原帖 · 一至三面合篇",
      "url": "https://www.xiaohongshu.com/explore/6ad87988000000002a0300ce"
    },
    {
      "label": "NCCL Tests",
      "url": "https://github.com/NVIDIA/nccl-tests"
    },
    {
      "label": "NVIDIA 矩阵乘性能指南",
      "url": "https://docs.nvidia.com/deeplearning/performance/dl-performance-matrix-multiplication/index.html"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "把设备互联换成 NVLink，应该怎样重选并行策略？",
      "answer": "先测目标消息大小下的 P2P、All-Reduce 和 All-to-All 延迟与有效带宽，再把实测值放回每层通信模型。互联更快会扩大 TP、跨卡专家或 CP 的可用范围。若原来卡在小 GEMM 或 HBM，上更多 TP 仍可能变慢。固定总卡数扫 TP×DP 等组合，比较关键请求时延和满足 SLO 的吞吐。"
    },
    {
      "question": "怎么算一个算子的性能上限？",
      "answer": "把有效算力、不同层级带宽、指令吞吐和依赖链都换成时间下界，先取最大值。以 GEMM 为例，乘加量约 2MNK，理想流量至少覆盖 A、B 和输出，若还读原 C 也要计入。用实测读写量和同形状高性能库校正，再把暴露在关键路径上的占比代入端到端估算。"
    },
    {
      "question": "用 AI 辅助算子研发，怎样避免只得到一个看似能跑的实现？",
      "answer": "先提供接口、布局、精度、参考实现和可复现慢例，让 AI 给出可证伪的瓶颈假设。独立保留随机和边界测试，做差分、越界与竞态检查。性能用相同输入、预热和计时区间比较，核对 profiler 里的预期变化，最后由人审阅同步、资源生命周期和回退分支。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-tencent-ads-infra-1",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "腾讯营销",
  "series": "momo-tencent-ads",
  "title": "一面",
  "order": 1,
  "keywords": [
    "PCIe",
    "FlashAttention",
    "变长序列",
    "MFU"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6ae99cc5000000000e00ccbc"
    },
    {
      "label": "nvidia-smi 拓扑说明",
      "url": "https://docs.nvidia.com/deploy/nvidia-smi/"
    },
    {
      "label": "NCCL Tests",
      "url": "https://github.com/NVIDIA/nccl-tests"
    },
    {
      "label": "NVIDIA 矩阵乘性能指南",
      "url": "https://docs.nvidia.com/deeplearning/performance/dl-performance-matrix-multiplication/index.html"
    },
    {
      "label": "FlashAttention-2",
      "url": "https://arxiv.org/abs/2307.08691"
    },
    {
      "label": "FlashAttention-3",
      "url": "https://arxiv.org/abs/2407.08608"
    },
    {
      "label": "FlashAttention-4",
      "url": "https://arxiv.org/abs/2603.05451"
    },
    {
      "label": "FlashAttention 的 SM120 前向代码",
      "url": "https://github.com/Dao-AILab/flash-attention/blob/main/flash_attn/cute/flash_fwd_sm120.py"
    },
    {
      "label": "FlashAttention 变长接口",
      "url": "https://github.com/Dao-AILab/flash-attention/blob/main/flash_attn/flash_attn_interface.py"
    }
  ],
  "questions": [
    {
      "question": "怎样读 PCIe 拓扑，判断哪些卡之间通信更快？",
      "answer": "先看 nvidia-smi topo -m。PIX、PXB 表示经单个或多个 PCIe 桥，PHB 经主机桥，SYS 还跨 NUMA 域，NV# 表示 NVLink 连接。结合 GPU/NIC 的 NUMA 亲和、P2P 是否可用、链路宽度与共享上行带宽，再用点对点和实际 collective 测试确认。"
    },
    {
      "question": "FP8 GEMM 说的“对齐”具体是哪些东西？",
      "answer": "区分矩阵维度是否适配 MMA tile、地址和 leading dimension 是否满足向量化访问，以及 block scale 的粒度和排布。FP8 每元素 1 B，若沿连续维做 16 B 向量化，一组是 16 个元素。具体 kernel 还可能要求更大的 K 分组。先查所用实现的约束，再量化 padding 与 fallback 的代价。"
    },
    {
      "question": "Attention 的 Tile、Warp 数和流水级数怎么选？",
      "answer": "增大 query tile 可以复用更多 KV，却会扩大输出累加器和行统计量。增大 KV tile 能减少循环次数，也会增加 SMEM 和边界浪费。结合 head_dim、因果掩码和长度分布，扫 query/KV 块大小、warp 数和 stage，比较实际吞吐、寄存器溢出、SMEM 占用与尾块利用率。"
    },
    {
      "question": "FlashAttention 2、3、4 分别优化什么？SM120 该怎么适配？",
      "answer": "FA2 改进线程块并行和 warp 分工，减少跨 warp 归约及非矩阵开销。FA3 针对 Hopper 将 TMA、WGMMA 和 softmax 重叠。FA4 在数据中心 Blackwell 路径上针对矩阵单元与指数运算吞吐差距，利用 TMEM 和更细的流水编排。\n\n上游 CuTeDSL 另有 SM120 实现，常规半精度前向沿用 warp 级 mma.sync 路径，按可用 SMEM 重选 tile。部署时要独立验证 head_dim、varlen、分页 KV 和 split 等所需功能。"
    },
    {
      "question": "变长 batch 如何用 cu_seqlens 表示？为什么不能让不同请求相互看见？",
      "answer": "把各请求的有效 token 顺序拼接，cu_seqlens 存累积边界。长度 [3,5,2] 对应 [0,3,8,10]，第二条请求占 [3,8)。kernel 据此定位该序列的 Q/K/V，因果位置从本序列边界计算。Q、KV 长度不同时分别传各自的边界，提供的最大长度要覆盖实际最长序列。"
    },
    {
      "question": "变长 Attention 如何统计有效 FLOPs、吞吐和 MFU？",
      "answer": "只算 QKᵀ 与 PV，设 Q 头数 h、头维 d，乘加按 2 FLOPs。全注意力约为 4hd·Σ(qᵢkᵢ)。无历史前缀的因果自注意力改用 4hd·Σ[Lᵢ(Lᵢ+1)/2]。已有 Hᵢ 个历史位置时，每条有效位置对为 qᵢHᵢ+qᵢ(qᵢ+1)/2。\n\n有效 token 数除以墙钟时间得到 tokens/s。算子有效 FLOPs 除以时间得到算子吞吐。整模 MFU 再计入投影、FFN 等模型计算，除以同区间所有设备对应精度的理论峰值。对齐 padding 与掩码的计数口径。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-ant-infra-1",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "蚂蚁集团",
  "series": "momo-ant",
  "title": "一面",
  "order": 1,
  "keywords": [
    "视频生成",
    "推理框架",
    "偶发故障",
    "算子适配"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6aa7a4db000000002a025724"
    },
    {
      "label": "xDiT 推理引擎",
      "url": "https://github.com/xdit-project/xDiT"
    },
    {
      "label": "PipeFusion 论文",
      "url": "https://arxiv.org/abs/2405.14430"
    },
    {
      "label": "NVIDIA Compute Sanitizer",
      "url": "https://docs.nvidia.com/compute-sanitizer/ComputeSanitizer/index.html"
    },
    {
      "label": "Nsight Systems 用户指南",
      "url": "https://docs.nvidia.com/nsight-systems/UserGuide/index.html"
    },
    {
      "label": "CUDA 最佳实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    }
  ],
  "questions": [
    {
      "question": "视频生成提出 10～30 倍加速目标，如何拆方案并验收？",
      "answer": "先固定基线、帧数、分辨率、采样步数、精度和卡数，明确目标是单视频延迟还是集群吞吐。拆开文本与视觉编码、去噪各步、VAE 和搬运。若有 10% 的串行时间完全无法优化，单靠其他部分无法突破 10 倍。\n\n先测等质量的算子融合、并行和调度，再单独评估蒸馏减步、量化、跨步复用等可能影响质量的方案。每步消融都报延迟、吞吐、卡秒、显存和盲评或任务质量，最终在同一套用例上做端到端对照。"
    },
    {
      "question": "内部视频推理框架与 SGLang、vLLM 怎么比较？",
      "answer": "先把实际版本、目标模型和硬件对齐，核对视频去噪调度、时空切分、条件编码复用、VAE、多卡通信和逐阶段显存管理。再用同一批请求比较冷启动、稳态延迟、吞吐、峰值显存和质量。自研收益应落到具体缺口、节省的卡秒或可维护的后端接口。"
    },
    {
      "question": "线上偶现错图、NaN 或超时，怎么缩小复现范围？",
      "answer": "记录模型与驱动版本、随机种子、输入形状、去噪步、同批邻居和并发时间线。重放失败批次，按阶段保存张量摘要，二分定位第一个偏差。若同步执行后故障消失，重点查跨流依赖、异步拷贝、缓存复用和越界。若只在某个精度复现，比较该层激活范围、累加精度和缩放。"
    },
    {
      "question": "AI 写的 GPU kernel 如何自测，避免参考答案也错？",
      "answer": "先独立实现朴素的高精度参考，保留隐藏随机输入与边界用例。覆盖非对齐尺寸、极小形状、极端数值与非连续 stride，比较绝对误差、相对误差和异常值。再用 Compute Sanitizer 分别查非法访存、共享内存竞态和同步错误。最后与生产基线比较稳态速度和整模收益。"
    },
    {
      "question": "把推理引擎迁到国产加速器，应按什么顺序做？",
      "answer": "先核对运行时、算子覆盖、dtype、布局、图编译和通信接口，建立能端到端正确执行的路径。对齐预处理、权重转换和随机性，逐层比较同一输入下的输出。再根据设备 profiler 优先解决回退、隐式格式转换、访存和通信等待。每项优化都进入跨设备的数值与性能回归。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-ant-infra-2",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "蚂蚁集团",
  "series": "momo-ant",
  "title": "二面",
  "order": 2,
  "keywords": [
    "TileLang",
    "算子融合",
    "Diffusion",
    "回归测试"
  ],
  "sources": [
    {
      "label": "原帖 · 二面",
      "url": "https://www.xiaohongshu.com/explore/6ae999af000000000301520a"
    },
    {
      "label": "TileLang 项目与示例",
      "url": "https://github.com/tile-ai/tilelang"
    },
    {
      "label": "Triton 官方教程",
      "url": "https://triton-lang.org/main/getting-started/tutorials/index.html"
    },
    {
      "label": "CUDA 最佳实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "DiT 论文",
      "url": "https://arxiv.org/abs/2212.09748"
    },
    {
      "label": "Gated DeltaNet",
      "url": "https://arxiv.org/abs/2412.06464"
    },
    {
      "label": "vLLM 混合缓存管理",
      "url": "https://docs.vllm.ai/en/latest/design/hybrid_kv_cache_manager/"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "TileLang、Triton 和 CUDA 写算子时怎么选？",
      "answer": "CUDA 可以直接控制线程映射、数据搬运、同步与底层指令，适合需要精确控制的架构特化路径。Triton 常以 program 处理一个数据块，表达索引、矩阵乘与归约，适合快速实现融合。TileLang 以 tile 操作和可调流水表达多级存储与矩阵计算。最终按目标设备、支持的布局、调试成本与实际性能决定。"
    },
    {
      "question": "Diffusion 引擎和 AR 服务的性能指标有什么不同？",
      "answer": "Diffusion 固定分辨率、帧数、采样步数与引导配置，报告单样本完成延迟、图像或视频吞吐、每步去噪时间和峰值显存，改变采样过程还要报告质量。流式 AR 更关心 TTFT、TPOT、ITL 分位数、输出 tokens/s 和满足延迟预算的请求吞吐。"
    },
    {
      "question": "什么时候值得融合算子？怎样消融，什么时候停止？",
      "answer": "先识别可省掉的中间张量落地、重复读取和 launch。每次只融合一个边界，在同一组 shape 上比较原实现、局部融合和全融合。若寄存器溢出、过大的 SMEM 或串行依赖使整体回退，就缩小融合范围。达到目标后，若收益落在测量波动内或只改善极少数冷门 shape，就保留更易维护的实现。"
    },
    {
      "question": "短 kernel 跑得很快，服务为什么还会 Host Bound？",
      "answer": "GPU 执行时间可能短于 Python 调度、框架分发和 CPU 提交耗时。用 Nsight Systems 看 GPU 空档能否与主机提交或同步对齐，再比较预分配、CUDA Graph、批量提交和融合版本。若 kernel 本身耗时相近、整步明显变快，就说明减少提交间隔有效。"
    },
    {
      "question": "线性注意力的性能瓶颈在哪？",
      "answer": "Prefill 的分块并行部分可能卡在矩阵乘和块间状态传递。Decode 逐个 token 更新定长状态，低 batch 下往往要看状态矩阵读写、门控、小算子启动及并行度。对比不同序列长度和 batch 的吞吐，检查状态能否驻留片上。混合模型还要单列全注意力层的 KV 成本。"
    },
    {
      "question": "一个算子从开发到交付，要怎样保证跨硬件回归可定位？",
      "answer": "建立按设备架构、dtype、shape、stride 和掩码划分的用例矩阵。用高精度参考比较误差，覆盖尾块、空输入、动态形状和极端数值。对训练算子还要验反向与梯度。\n\n性能按硬件分别维护基线，记录驱动、编译器、时钟和后端选择。预热后重复采样，分别检查正确性、常用形状性能与整模收益。失败时保存最小复现输入和 profiler 证据。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-bytedance-infra-2",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "字节跳动",
  "series": "momo-bytedance",
  "title": "二面",
  "order": 2,
  "keywords": [
    "TMA",
    "SMEM",
    "算子融合",
    "任务划分"
  ],
  "sources": [
    {
      "label": "原帖 · 二面",
      "url": "https://www.xiaohongshu.com/explore/6ae9a001000000001a026375"
    },
    {
      "label": "NVIDIA PTX ISA",
      "url": "https://docs.nvidia.com/cuda/parallel-thread-execution/"
    },
    {
      "label": "Hopper 调优指南",
      "url": "https://docs.nvidia.com/cuda/hopper-tuning-guide/index.html"
    },
    {
      "label": "CUDA 最佳实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    },
    {
      "label": "NVIDIA 矩阵乘性能指南",
      "url": "https://docs.nvidia.com/deeplearning/performance/dl-performance-matrix-multiplication/index.html"
    }
  ],
  "questions": [
    {
      "question": "TMA、cp.async 和 mbarrier 怎样配合双缓冲？",
      "answer": "cp.async 常由线程组分担地址计算与复制，按组提交并等待。TMA 可由一个线程发起 tensor map 描述的大块搬运。以 TMA 读入为例，先初始化 barrier，登记本轮期望完成的字节数并发起搬运。消费者等该阶段完成才读，处理完再通知生产者可以覆盖。多次复用时按 phase 区分轮次，防止读到上一轮信号。"
    },
    {
      "question": "多个 CUDA Stream 为什么可能串行？Occupancy 越高越好吗？",
      "answer": "stream 内按提交顺序执行，跨 stream 的事件依赖、某些默认流语义、显式同步或资源用尽都会限制重叠。Occupancy 是驻留活跃 warp 数与硬件上限的比值，受寄存器、SMEM 和 CTA 限额约束。足够隐藏延时后，继续压低每线程寄存器可能导致 spill，实际性能要看吞吐与 stall。"
    },
    {
      "question": "Warp 连续读 64-bit Shared Memory，是否一定有两路 Bank Conflict？",
      "answer": "看同一个硬件事务里的访问。常见 32 个 bank、每个 bank 每次 4 B，32 个 lane 连续读取对齐的 64-bit 数，总量 256 B。若按两个理想的 128 B wavefront 服务，每个半 warp 恰好覆盖 32 个 bank，无额外冲突。\n\n对照生成的共享内存指令宽度、地址步长和 Nsight 的实际与理想 wavefront 数。若编译器拆成不同宽度的访问，必须按真实指令重新分析。"
    },
    {
      "question": "已经融合的算子在哪些情况下值得拆开？",
      "answer": "融合能省中间结果与发射成本，却会延长变量生命周期，限制 tile 选择、增加同步和 spill。若各阶段最佳并行形状差异很大、某阶段可用专用库，或拆开能和通信重叠，独立 kernel 可能更快。对照整段墙钟时间和 HBM 流量，保留精度与尾块回归。"
    },
    {
      "question": "怎么快速估一层 Transformer 前向的 FLOPs？",
      "answer": "对标准 Dense MHA，设 T 个 token、隐藏维 H，QKV 与输出投影约 8TH² FLOPs。普通两层 FFN 的中间维为 F 时约 4THF，SwiGLU 三个投影约 6THF。按一次乘加 2 FLOPs，单条长度 L 的双向 Attention 两次矩阵乘约 4L²H，因果有效量约 2L(L+1)H。GQA 要按更窄的 K/V 输出维修正投影项。"
    },
    {
      "question": "手撕代码 · N 个连续任务分给 M 张卡，每卡至少一个，怎样最小化最长工期？",
      "answer": "假设任务耗时非负、卡同速、每卡处理一个连续非空段。若 M>N 或 M<1 则无解。对时间上限二分，下界为最大单任务耗时和平均耗时上取整的较大值，上界为总耗时。\n\n从左到右贪心装入，放下一个任务会超限就换卡。最少所需段数≤M 时可行，多出的卡通过拆段用满。整数耗时下时间 O(N log(总耗时+1))，额外空间 O(1)。需要返回方案时从尾部重建，给剩余各卡至少预留一个任务。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-bytedance-infra-3",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "字节跳动",
  "series": "momo-bytedance",
  "title": "三面",
  "order": 3,
  "keywords": [
    "MoE 通信",
    "视频生成",
    "线性注意力",
    "Softmax"
  ],
  "sources": [
    {
      "label": "原帖 · 三面",
      "url": "https://www.xiaohongshu.com/explore/6ae9a64d0000000016005888"
    },
    {
      "label": "DeepEP 早期双路径实现",
      "url": "https://github.com/deepseek-ai/DeepEP/tree/7b0c25f864cc7a2d95d7e3c3c2b7c13b22116063"
    },
    {
      "label": "DiT 论文",
      "url": "https://arxiv.org/abs/2212.09748"
    },
    {
      "label": "DeepSpeed Ulysses",
      "url": "https://arxiv.org/abs/2309.14509"
    },
    {
      "label": "Ring Attention",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "Gated DeltaNet",
      "url": "https://arxiv.org/abs/2412.06464"
    },
    {
      "label": "vLLM 混合缓存管理",
      "url": "https://docs.vllm.ai/en/latest/design/hybrid_kv_cache_manager/"
    },
    {
      "label": "Sarathi-Serve 分块调度",
      "url": "https://arxiv.org/abs/2403.02310"
    }
  ],
  "questions": [
    {
      "question": "MoE 的 EP 如何按目的地去重并把通信与计算重叠？",
      "answer": "同一 token 的多个专家若在同一目标 rank，可先合并其目的地，发送一份激活及完整路由元数据，在目的端排列到各专家。跨机还可先按节点聚合，在节点内分发。每条专家输出仍按原路由权重参加合并。\n\n将 micro-batch 或 token 分块，前块做专家 GEMM 时后块可 dispatch，前块回传也可和独立计算重叠。用事件保证缓冲生命周期，检查最忙专家、跨机字节数和暴露的通信尾巴。"
    },
    {
      "question": "视频 DiT 和 AR 为什么会选不同的 Ulysses / Ring 策略？",
      "answer": "视频 DiT 常在每轮处理整段时空 token，长序列适合用 Ulysses 将序列切分重排为头切分，或用 Ring 流式交换 KV 以降低临时峰值。Ulysses 要看可切头数与 All-to-All 带宽，Ring 要看分块计算能否覆盖相邻传输。AR 长 Prefill 也可用这些办法，但要处理因果负载不均。单步 Decode 的 Q 很少，更适合留住历史 KV 分片、交换短 Q 与局部统计量。"
    },
    {
      "question": "混合线性注意力在 Prefill 和 Decode 两个阶段如何执行？",
      "answer": "线性层可把 Prefill 拆为块内并行计算和块间递归状态传递，Decode 时用一个新 token 更新前一状态。全注意力层依旧写入并访问分页 KV。调度器要同时记录两类状态对应的前缀边界。发生前缀复用或投机回滚时，递归状态必须恢复到正确快照或重放到目标位置。"
    },
    {
      "question": "混合模型如何做 Continuous Batching？",
      "answer": "按本轮可用 token、KV 页与递归状态槽位做准入。优先满足在跑请求的延迟目标，再把长 Prefill 切成小块填充剩余预算。组批时明确每条请求的序列长度、页表、状态索引和有效行，完成或取消后同步回收。每轮检查长输入的等待时间，避免新请求长期饥饿。"
    },
    {
      "question": "手撕代码 · 一维 Softmax 长到无法放进单个 CTA，怎么分三阶段？",
      "answer": "第一阶段各 CTA 读一段，保存局部最大 mᵢ 和局部和 lᵢ=Σexp(x−mᵢ)。第二阶段跨块归约，求 m=max(mᵢ)，再求 l=Σlᵢ·exp(mᵢ−m)。第三阶段并行重读输入，写出 exp(x−m)/l。\n\n分块统计用 FP32，尾部无效位置屏蔽。普通 CTA 内同步只能覆盖本块，跨块阶段可由同一 stream 上依序启动的 kernel 分隔。若所有位置都被 mask，按接口约定单独处理，避免除零。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-token-foundary-infra-1",
  "author": "momo（薄肌早睡中）",
  "role": "AI Infra",
  "company": "Token Foundary",
  "series": "momo-token-foundary",
  "title": "一面",
  "order": 1,
  "keywords": [
    "线上压测",
    "精度回归",
    "故障定位"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6aeb082d0000000003005b33"
    },
    {
      "label": "vLLM 在线压测参数",
      "url": "https://docs.vllm.ai/en/latest/cli/bench/serve/"
    },
    {
      "label": "PyTorch 张量精度比较",
      "url": "https://docs.pytorch.org/docs/stable/testing.html"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "如何设计通用的线上推理回归工具，让多个后端共用一组测试？",
      "answer": "将用例、执行、指标和判定分层。用例保存模型版本、原始输入或 token IDs、采样参数、并发与期望。后端适配器提供能力查询、预热、请求、流式事件解析、取消和错误映射。把返回结果归一为输出 token、时间戳、结束原因及可选 logits，缺失能力显式记录。"
    },
    {
      "question": "新版本或新硬件上线，如何自动跑功能、精度和性能测试？",
      "answer": "以镜像、模型或硬件配置变化触发，先跑冒烟和短小确定性用例，再覆盖长上下文、变长混批、并发、取消和异常输入。性能用相同到达率、长度分布和预热口径，报告 TTFT、TPOT、吞吐、显存及错误率。按设备和后端分别维护基线，波动大的用例重复测量，并保留环境与复现命令。"
    },
    {
      "question": "新旧后端生成结果不同，如何定位第一处偏差？",
      "answer": "先比较 tokenizer、聊天模板、特殊 token、位置和采样配置。固定输入及共同输出前缀，用 teacher forcing 比同一位置 logits 的误差、top-k 排名和领先幅度。若出现偏差，在同一前缀下按层取检查点，再逐个缩小到投影、位置编码、Attention、缓存写入或量化。抽样输出要做分布和任务质量测试。"
    },
    {
      "question": "如何监督 AI Coding 生成的回归工具，避免它用自己的逻辑证明自己正确？",
      "answer": "先由人制定协议、验收条件和独立参考答案，保留一组隐藏用例。让 AI 分小步实现适配器与指标，并通过人为注入错位 token、丢失流式片段、首 token 时间戳偏移等故障，验证工具确实能报警。人工复查计时、重试、失败分母及容差，避免异常样本被静默跳过。"
    }
  ]
});

interviewRounds.push({
  "id": "coding-zi-bian-liang-storage",
  "author": "陪小周在coding",
  "company": "自变量",
  "role": "高性能存储",
  "series": "coding-zbl-storage",
  "title": "技术面",
  "order": 1,
  "keywords": [
    "3FS",
    "链式复制",
    "HDFS / Ceph",
    "io_uring"
  ],
  "sources": [
    {
      "label": "原帖 · 自变量高性能存储",
      "url": "https://www.xiaohongshu.com/explore/6b2c79cd000000001401b80c"
    },
    {
      "label": "3FS 原始设计文档",
      "url": "https://github.com/deepseek-ai/3FS/blob/main/docs/design_notes.md"
    },
    {
      "label": "HDFS 架构",
      "url": "https://hadoop.apache.org/docs/current/hadoop-project-dist/hadoop-hdfs/HdfsDesign.html"
    },
    {
      "label": "HDFS Federation",
      "url": "https://hadoop.apache.org/docs/current/hadoop-project-dist/hadoop-hdfs/Federation.html"
    },
    {
      "label": "Ceph RBD 副本读策略",
      "url": "https://docs.ceph.com/en/squid/rbd/rbd-config-ref/"
    },
    {
      "label": "Ceph 数据放置",
      "url": "https://docs.ceph.com/en/squid/rados/operations/data-placement/"
    },
    {
      "label": "Raft 论文",
      "url": "https://raft.github.io/raft.pdf"
    },
    {
      "label": "Paxos Made Simple",
      "url": "https://lamport.azurewebsites.net/pubs/paxos-simple.pdf"
    },
    {
      "label": "io_uring 手册",
      "url": "https://man7.org/linux/man-pages/man7/io_uring.7.html"
    }
  ],
  "questions": [
    {
      "question": "3FS 为什么可以弱化客户端数据读缓存？哪些缓存仍然有用？",
      "answer": "训练数据集大、并发扫描或打乱采样时，单机重复读的比例可能很低。数据缓存会多占内存、引入拷贝和失效协调。3FS 用条带化、SSD 并行与 RDMA 提高直接读取的吞吐，适合这种负载。\n\n要区分文件数据和元数据。3FS 的存储引擎仍会缓存 chunk 元数据。判断是否值得缓存某类数据，应测热集大小、重复访问间隔、命中率，以及失效成本和尾延迟。"
    },
    {
      "question": "3FS 的链式复制怎么写？从任意一个副本读，如何避免读到未提交版本？",
      "answer": "以 A→B→C 为例，写请求从链头进入，沿链传播 pending 版本。链尾提交后，确认沿反方向返回，各节点推进已提交版本。正常情况下，对一个 chunk 的读取可以分散到多个可读副本。\n\n3FS 公开实现中，若本地同时有已提交和待提交版本，严格读会收到特殊状态，客户端可稍后重试。经典 CRAQ 在这种情况下可以向链尾查询已提交版本。3FS 的 relaxed read 允许取 pending 版本，调用方要能接受相应语义。"
    },
    {
      "question": "HDFS 的典型瓶颈是什么？大量小文件时怎么优化元数据？",
      "answer": "一个命名空间的活跃 NameNode 维护目录树、文件和块映射。大量小文件会放大堆内存、GC、目录遍历和 open RPC 压力。HDFS 适合大文件流式访问，随机小写和频繁目录操作通常更吃力。\n\n先把小样本合并成大分片，用索引定位样本偏移，批量读取并减少反复 open。再考虑按业务做 Federation 分摊命名空间。HA 主要解决可用性。3FS 则把元数据放进事务 KV 存储，让无状态元数据服务横向扩展。"
    },
    {
      "question": "Ceph 和 Raft 的读带宽能随副本数线性增长吗？",
      "answer": "先限定比较层级。Ceph 是存储系统，Raft 是复制日志的共识协议。Ceph RBD 默认由每个 PG 的 primary 接读，不同 PG 的 primary 可以分散在不同 OSD。受支持的配置也能启用均衡或就近副本读。\n\nRaft 的强一致读取要确认领导权和已提交进度。Follower 可向 Leader 取得安全读索引并等本地应用到该位置。增加副本只有在读请求真正分摊、热点和网络允许时才会提升吞吐，复制写还要付出额外代价。"
    },
    {
      "question": "Raft 与 Paxos 都靠多数派，具体有什么区别？",
      "answer": "多数派交集让后续决策能够继承已经达成的值。基础 Paxos 解决单值提议，Multi-Paxos 用稳定领导者并行推进多条日志。Raft 将问题拆成任期选举、日志复制和安全性，用投票时的日志新旧检查、前缀匹配与提交规则限制领导者行为。\n\n工程追问看故障恢复。Raft 新 Leader 需要修复冲突日志，按多数派直接推进提交时还受当前任期约束。线性一致读还要处理旧 Leader 与集群失联的情况。"
    },
    {
      "question": "HDFS、Ceph 分别如何均衡负载？容量均衡后为什么还有热点？",
      "answer": "HDFS 在副本放置时考虑机架与节点，用 Balancer 在节点间迁移块，客户端可从多个副本中选择读取。Ceph 先把对象映射到 PG，再用 CRUSH 按权重和故障域选 OSD，能通过调整放置和 primary 分布改善均衡。\n\n磁盘占用均匀仍可能有少量热文件、热 PG 或网卡瓶颈。看每节点的读写带宽、IOPS、队列、尾延迟和恢复流量，再选择副本读、热数据拆分或限速迁移。"
    },
    {
      "question": "io_uring 如何降低异步 I/O 开销？用上以后就一定零拷贝吗？",
      "answer": "用户态和内核共享提交队列 SQ 和完成队列 CQ。应用填 SQE、批量提交，内核完成后写 CQE，用 user_data 把乱序完成与请求对应。注册文件和缓冲区可以减少重复查找和固定内存的成本，SQPOLL 可用轮询线程降低提交侧系统调用频率。\n\n共享环减少的是控制信息往返，载荷是否拷贝要看缓冲模式、direct I/O、文件系统和设备路径。压测同时扫队列深度与块大小，检查 CPU、IOPS、尾延迟和在途缓冲区生命周期。"
    },
    {
      "question": "块存储、对象存储和分布式文件系统怎么选？什么情况下值得自建？",
      "answer": "块存储暴露块地址，应用可在上面建文件系统，适合随机读写。对象存储按 key 访问，适合数据集分片、归档和 checkpoint，需核对范围读与目录操作语义。分布式文件系统适合大量节点共享同一目录树，尤其是依赖 rename 或目录级操作的作业。\n\n先拿真实训练 trace 测聚合带宽、P99、故障恢复与 GPU 等数时间。自建要把设备折旧、机房网络、冗余和运维计入成本，云侧要计入请求费、出网和峰值吞吐配额，再比较满足同一 SLO 的总成本。"
    }
  ]
});

interviewRounds.push({
  "id": "coding-xhs-infra-rl",
  "author": "陪小周在coding",
  "company": "小红书",
  "role": "AI Infra（RL 方向）",
  "series": "coding-xhs-rl",
  "title": "面试复盘（原帖未拆轮次）",
  "order": 1,
  "keywords": [
    "异步 RL",
    "权重同步",
    "Rollout",
    "Sandbox"
  ],
  "sources": [
    {
      "label": "原帖 · 小红书 RL 方向",
      "url": "https://www.xiaohongshu.com/explore/6b2c7d35000000000401ece3"
    },
    {
      "label": "verl Fully Async 设计",
      "url": "https://github.com/verl-project/verl/blob/main/docs/advance/fully_async.md"
    },
    {
      "label": "slime 分布式权重同步实现",
      "url": "https://github.com/THUDM/slime/blob/main/slime/backends/megatron_utils/update_weight/update_weight_from_distributed.py"
    },
    {
      "label": "slime 增量权重同步",
      "url": "https://github.com/THUDM/slime/blob/main/docs/en/advanced/delta-weight-sync.md"
    },
    {
      "label": "SandboxFusion",
      "url": "https://github.com/bytedance/SandboxFusion"
    }
  ],
  "questions": [
    {
      "question": "RL Infra 什么情况下值得自研？怎么和 verl、slime 做选型比较？",
      "answer": "先用同一训练任务跑出开源基线，画清采样、工具执行、打分、训练和权重同步的时间线。比较目标模型能否接入、并行布局是否兼容、跨机数据量、故障恢复粒度和调度需求。\n\n能替换局部模块时，优先复用模型执行、训练和采样后端。若跨集群、异构算力、多轮 Agent 状态或容错策略持续受统一调度模型限制，再考虑自研控制面。验收要同时看达到相同评测分数的时间、GPU 小时、有效样本率和维护成本。"
    },
    {
      "question": "训练端和 Rollout 的 TP、PP 布局不同，如何同步新策略权重？",
      "answer": "先用逻辑参数名、全局 shape 和分片范围建立映射。按层或按字节上限分桶，取回训练分片，必要时重组 QKV 和专家，再按推理端的 TP/PP/EP 布局切分、传输与加载。相同分片可一对多广播，不同分片可以定向发送。\n\n给一次更新分配策略版本。全部必要分片到齐并校验后，在安全边界切换，旧请求继续使用一致版本或按约定重启。记录每条轨迹使用的实际版本，并防止新权重复用旧权重产生的前缀 KV。"
    },
    {
      "question": "Rollout 回传样本也用广播会出什么问题？",
      "answer": "策略参数可能被多个推理副本共用，训练样本通常由各 DP rank 消费不同分片。把所有轨迹广播给全部训练进程，会放大网络流量、重复占内存，还会让慢接收者拖住所有进程。\n\n可让生成端把 token IDs、行为策略 logprob、reward、mask、组 ID 和策略版本按样本写到有界队列。控制面传索引，训练端按 token 预算或分组取所需分片。若一个 TP 组确实要相同输入，再在组内分发。"
    },
    {
      "question": "同步和异步 RL 各自怎么处理长尾？为什么只看生成 tokens/s 容易误判？",
      "answer": "同步模式等这一批所需轨迹到齐，长回答、慢工具和奖励服务容易拖住迭代。可以按预估时长分桶、动态补位，并对工具调用设超时。异步模式让 Rollout 与训练并行，通过有界队列和背压控制在途样本。\n\n要按同一组 prompt 的采样要求组批。总挑最先完成的样本，会让短回答或简单任务过度代表。除了吞吐，还要看组完成率、样本丢弃率、版本差和达到目标奖励所需的墙钟时间。"
    },
    {
      "question": "maxStaleness 怎么定义和设置？策略陈旧会影响什么？",
      "answer": "如果按版本定义，可令 lag=消费时策略版本−生成时策略版本。先确认版本在每次梯度更新还是每次权重发布时递增。部分框架用超发样本比例控制陈旧度，参数值不能直接当成版本数。\n\n陈旧样本来自旧行为策略，策略差异大时重要性权重方差可能上升。记录实际行为 logprob，按算法做校正或裁剪，监控 KL、有效样本量、丢弃率和奖励曲线。先用同步小规模基线，再逐步放宽滞后上限，找到收敛质量与利用率都可接受的范围。"
    },
    {
      "question": "代码类 RL 为什么会卡 CPU 和 Sandbox？冷热启动与缓存怎么优化？",
      "answer": "一次样本可能触发环境创建、依赖准备、编译、执行测试和结果解析。CPU 或磁盘排队会让 GPU 空等。逐段记录排队与执行 P95/P99、CPU 核时、缓存命中和超时比例，区分资源不足与冷启动。\n\n可维护预热环境池，复用只读镜像、依赖和按代码、编译器、参数及架构索引的编译产物。每个任务隔离可写目录、进程和资源配额，执行后清理。结果缓存还要覆盖测试集与环境版本，含随机性或外部状态的评测需谨慎复用。"
    }
  ]
});

interviewRounds.push({
  "id": "coding-bytedance-infra-2",
  "author": "陪小周在coding",
  "company": "字节跳动",
  "role": "AI Infra（非 Seed、非方舟）",
  "series": "coding-bytedance-infra",
  "title": "二面",
  "order": 2,
  "keywords": [
    "CUDA Graph",
    "FSDP",
    "GPU Top-K",
    "海量数据"
  ],
  "sources": [
    {
      "label": "原帖 · 字节 AI Infra 多轮复盘",
      "url": "https://www.xiaohongshu.com/explore/6b2dd320000000000401d0f0"
    },
    {
      "label": "NVIDIA CUDA Graphs",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/04-special-topics/cuda-graphs.html"
    },
    {
      "label": "PyTorch FSDP2",
      "url": "https://docs.pytorch.org/docs/stable/distributed.fsdp.fully_shard.html"
    },
    {
      "label": "NCCL Tests 流量口径",
      "url": "https://github.com/NVIDIA/nccl-tests/blob/master/doc/PERFORMANCE.md"
    },
    {
      "label": "PyTorch CUDA TopK 源码",
      "url": "https://github.com/pytorch/pytorch/blob/main/aten/src/ATen/native/cuda/TensorTopK.cu"
    }
  ],
  "questions": [
    {
      "question": "CUDA Graph 和 Kernel Fusion 各省什么？能一起用吗？",
      "answer": "CUDA Graph 捕获一组 GPU 操作及依赖，实例化后重复提交，减少 CPU 逐个发 kernel 的开销。Kernel Fusion 把多个计算放进同一个 kernel，让中间量留在寄存器或共享内存，节省中间张量的 HBM 读写和部分启动开销。\n\n两者可组合。动态 shape 常按尺寸分桶，复用稳定地址的输入缓冲区。对比前后 CPU 提交间隙、GPU 时间、HBM 字节与寄存器溢出，融合太大也可能降低驻留率。"
    },
    {
      "question": "Ring All-Reduce 的通信量怎么算？为什么常拆成 Reduce-Scatter 和 All-Gather？",
      "answer": "设 p 个 rank、完整张量 S 字节。两个阶段各走 p−1 步，每步每卡发送 S/p。每卡单向发送 2(p−1)S/p，接收等量，全组发送 2(p−1)S。第一阶段规约后每卡拿到一段结果，第二阶段让所有卡拼齐。\n\n例如 p=8、S=1 GiB，每卡各发和收 1.75 GiB。若下游只消费分片，就有机会省去即时 All-Gather。估时间还要计每步固定延迟、有效带宽与重叠程度。"
    },
    {
      "question": "DDP 和 FSDP 的显存与通信分别怎么估？",
      "answer": "普通 DDP 各卡复制参数、梯度和优化器状态，每轮通常对梯度做 All-Reduce。FSDP 全分片把三类状态按组切开，计算某个参数组前按需 All-Gather，反向后用 Reduce-Scatter 留下本卡的梯度分片。峰值还要计激活、临时展开参数和预取缓冲。\n\n令 f=(p−1)/p、P 和 G 分别为全模型参数与梯度的实际通信字节数。按 Ring 每卡发送计，每步各做一次前反向且前向后重分片时，DDP 约为 2fG，FSDP 约为 f(2P+G)。前向后保留完整参数可少一次 All-Gather，但会多占显存。"
    },
    {
      "question": "DP、TP、PP、EP 与 FSDP 分别沿什么维度切？",
      "answer": "DP 切样本，TP 切层内张量，PP 切模型深度，EP 切专家。FSDP 属于分片数据并行，在 DP 组内分摊训练状态。把频繁通信放进高速互联域，并按瓶颈组合方案。\n\n例如状态太大优先评估 FSDP，单层即使临时展开也放不下可叠加 TP。跨节点可按层切 PP，代价是流水线空闲。MoE 开 EP 后要额外评估路由不均和 token 跨卡交换。"
    },
    {
      "question": "手撕 Top-K，如何用最小堆在单遍流里找最大的 k 个数？",
      "answer": "维护容量 k 的最小堆，堆顶是当前第 k 大。先填满，之后只在 x 大于堆顶时替换并下沉。任一步堆内都是已见元素中最大的 k 个。需要降序输出时，最后再排这 k 个。\n\n遍历耗时 O(n log k)，额外空间 O(k)。k≤0 返回空，k≥n 时保留全部。若要求相同值按原顺序稳定选择，把原始下标纳入比较键。"
    },
    {
      "question": "GPU Top-K 怎么做？PyTorch 的 mbtopk 为什么要多个 Block 协作？",
      "answer": "对短行、小 k，可用 Warp 或单个 block 做局部选择。若只有少数超长行，每行仅派一个 block 会让大量 SM 闲置。mbtopk 即 multi-block top-k，将同一行的元素分给多个 block，协作找第 k 个数的阈值。\n\n以 PyTorch CUDA 的多块基数选择路径为例，每轮对当前候选前缀的下一组位做分桶计数，汇总后确定含第 k 名的桶。获得阈值后先写严格更优的元素，再从相等元素中补齐 k 个，用分段 scan 给各 block 分配写入偏移。若要求结果有序，还需处理选中集合的排序。"
    },
    {
      "question": "只给 int32，何时用直方图，何时用 Radix Select？负数如何处理？",
      "answer": "值域小时统计每个值的频次，从高到低累加找到第 k 大。完整 int32 值域有 2³² 个桶，光 4 字节计数器就要 16 GiB。可改成每轮取 8 bit、256 桶的基数选择。\n\n按位重解释为 uint32 后异或 0x80000000，把有符号升序映射成无符号升序。从高位往低位统计，跳过排名更高的整桶并更新剩余 k，只细分命中桶。区分按数值选第 k 大和按出现次数找重频项。"
    },
    {
      "question": "单机内存装不下所有 URL 或 IP，如何并行求精确频次 Top-K？",
      "answer": "先统一 URL 或 IP 的等价规则，按完整 key 的哈希分桶，让同一个 key 的记录落在同一分区。分区内用原 key 精确计数，再维护局部 Top-K，最后合并各分区的候选。定义统一的并列次序后，落在局部前 k 之外的 key 已经至少输给同分区 k 个 key。\n\n多个输入分片先各自做局部计数，再按 key 汇总，能降低网络和磁盘流量。若同一个 key 分散在多台机器，必须合完频次才能截断。大桶可二次分桶或外排，超热 key 可先分片聚合再做第二次合并。"
    }
  ]
});

interviewRounds.push({
  "id": "coding-bytedance-infra-3",
  "author": "陪小周在coding",
  "company": "字节跳动",
  "role": "AI Infra（非 Seed、非方舟）",
  "series": "coding-bytedance-infra",
  "title": "三面",
  "order": 3,
  "keywords": [
    "万卡训练",
    "ECC / SDC",
    "GEMM 校验"
  ],
  "sources": [
    {
      "label": "原帖 · 字节 AI Infra 多轮复盘",
      "url": "https://www.xiaohongshu.com/explore/6b2dd320000000000401d0f0"
    },
    {
      "label": "NVIDIA DCGM 硬件诊断",
      "url": "https://docs.nvidia.com/datacenter/dcgm/latest/learn/modules/dcgm-diagnostics.html"
    },
    {
      "label": "DCGM 矩阵与显存校验",
      "url": "https://docs.nvidia.com/datacenter/dcgm/latest/reference/diagnostics/plugins/diagnostic.html"
    },
    {
      "label": "CMU 随机化矩阵乘法校验",
      "url": "https://www.cs.cmu.edu/~harchol/Probability/chapters/chpt22.pdf"
    }
  ],
  "questions": [
    {
      "question": "从千卡扩到万卡，如何估算任务遇到故障的概率？",
      "answer": "假设单卡在给定时间窗内发生一次目标故障的概率是 p，各卡独立，N 卡至少一次的概率为 1−(1−p)ᴺ。若每卡失效率恒为 λ，任务遇到下一次单卡故障的平均间隔约为 1/(Nλ)。\n\n例如单卡每天发生这类故障的概率是 10⁻⁵，则千卡每天至少一次约 1%，万卡约 9.5%。这是算例。机架电源、网络或软件异常会造成相关故障，还要按真实故障域和作业中断记录校准。"
    },
    {
      "question": "Bit Flip 会带来什么后果？有 ECC 为什么还会遇到 SDC？",
      "answer": "翻转命中尾数、符号位或指数位时，数值影响可能相差多个数量级。ECC 能检测、纠正其覆盖范围内的部分错误。计算路径故障、覆盖范围外的状态或部分多位异常仍可能让错误结果流到下游。\n\nSDC 指错误数据在缺少及时显式报错的情况下被继续使用。要同时观察可纠正和不可纠正错误、Xid、NaN/Inf、梯度范数和异常 loss。出现训练异常后，保留输入、权重版本与设备映射，跨卡重放确认。"
    },
    {
      "question": "重复执行 GEMM 能发现哪些错误？全量复算太贵时怎么办？",
      "answer": "抽取关键层或随机步骤，用相同输入在另一设备或独立实现上复算，比较最大绝对误差、相对误差和异常值。采样率为 f 时，若每个异常独立被抽中的概率均为 f，n 次异常至少命中一次的概率是 1−(1−f)ⁿ。\n\n同卡同路径重跑可能重复同一个系统性错误。先确定混合精度、归约顺序和非确定性造成的正常误差范围，保护原始输入，再把可疑卡送入隔离诊断。"
    },
    {
      "question": "矩阵乘法怎样用行列校验和做低成本检查？",
      "answer": "若 C=AB，令 1 为全一向量，行和应满足 C1=A(B1)，列和应满足 1ᵀC=(1ᵀA)B。通过矩阵向量乘即可检查两个方向。单个元素错误常能从异常行和列交叉定位，多处错误可能相互抵消。\n\n实际 GEMM 若含 alpha、beta、偏置或激活，必须对齐计算语义。可以在非线性 epilogue 之前做线性关系校验，并为低精度积累误差设好容差。"
    },
    {
      "question": "Freivalds 如何验证矩阵乘积？漏检概率怎么算？",
      "answer": "独立均匀采样 0/1 向量 r，分别计算 A(Br) 和 Cr，比较两者。对于 n 阶方阵，每轮只做三次矩阵向量乘，复杂度 O(n²)。\n\n若 AB−C 有一行非零，固定随机向量除某个非零系数对应位以外的所有位，这一位的两种取值至多一种能让该行投影为 0。精确算术下，单轮漏检概率至多 1/2，独立重复 t 次至多 2⁻ᵗ。浮点场景要单独评估容差、溢出和数值误差。"
    },
    {
      "question": "万卡训练如何把检测、隔离和恢复串起来？",
      "answer": "持续收集各 rank 的进度、心跳、collective 时长和硬件健康指标。发现异常时关联作业、节点与拓扑，隔离可疑资源，复测后再恢复调度。\n\n定期保存模型、优化器、随机数与数据游标，分片全部落盘并校验成功后才发布 checkpoint。发现 SDC 要回滚到已知健康的版本。用故障间隔、检测与恢复时长、回滚损失和 checkpoint 开销评估有效训练时间。"
    }
  ]
});

interviewRounds.push({
  "id": "autumn-bytedance-infra-2",
  "author": "一叶知秋",
  "company": "字节跳动",
  "role": "AI Infra",
  "series": "autumn-bytedance-infra",
  "title": "二面",
  "order": 2,
  "keywords": [
    "推理排障",
    "分布式服务",
    "RAG",
    "Spring"
  ],
  "sources": [
    {
      "label": "原帖 · 字节 AI Infra 二面",
      "url": "https://www.xiaohongshu.com/explore/6b1a6aa80000000028010777"
    },
    {
      "label": "vLLM Metrics",
      "url": "https://docs.vllm.ai/en/latest/design/metrics/"
    },
    {
      "label": "DistServe 论文",
      "url": "https://arxiv.org/abs/2401.09670"
    },
    {
      "label": "FlashAttention 论文",
      "url": "https://arxiv.org/abs/2205.14135"
    },
    {
      "label": "NCCL GPU 拓扑排障",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/troubleshooting/gpu_troubleshooting.html"
    },
    {
      "label": "NCCL Tests 带宽口径",
      "url": "https://github.com/NVIDIA/nccl-tests/blob/master/doc/PERFORMANCE.md"
    },
    {
      "label": "Dynamo Planner",
      "url": "https://docs.nvidia.com/dynamo/knowledge-base/modular-components/planner"
    },
    {
      "label": "Elasticsearch 混合检索",
      "url": "https://www.elastic.co/docs/solutions/search/hybrid-search"
    },
    {
      "label": "Spring Bean 生命周期",
      "url": "https://docs.spring.io/spring-framework/reference/core/beans/factory-nature.html"
    },
    {
      "label": "Spring 依赖与循环引用",
      "url": "https://docs.spring.io/spring-framework/reference/core/beans/dependencies/factory-collaborators.html"
    }
  ],
  "questions": [
    {
      "question": "平均延迟稳定但 P99 突然升高，如何定位？",
      "answer": "先确认采样量、分位数聚合和超时是否被剔除，按时间窗、实例、模型版本、租户、输入输出长度与缓存命中分桶。取异常请求的 trace 对照相同长度的正常请求，分拆网关、排队、分词、Prefill、KV 传输、Decode 和网络回传。\n\n突发流量和大 prompt 造成排队，要看调度预算与队首阻塞。少数机器异常则查降频、CPU 抢占、内存压力和慢 rank。周期性毛刺重点对齐 GC、扩缩容、模型加载和后台存储任务。"
    },
    {
      "question": "GPU 利用率只有 30%，如何从服务层一路排到算子层？",
      "answer": "先明确 30% 是采样期内 GPU 忙碌时间、SM 吞吐还是 Tensor Core 使用率。看请求队列、每步 token 数与实际 batch，判断有没有足够工作。再看分词、调度和 CPU 下发是否让 GPU 出现长空隙。\n\nNsight Systems 用来定位同步、NCCL、拷贝和 launch gap。对主导 kernel 用 Nsight Compute 看 DRAM 带宽、算术强度、Tensor Core 和 Warp 停顿。小 batch Decode 即便计算吞吐低，也可能已经接近显存带宽上限。"
    },
    {
      "question": "TTFT 高与 TPOT 高分别先排查什么？",
      "answer": "TTFT 包含首 token 前的排队、输入处理、未命中前缀计算和首个输出返回。先看输入长度、排队时间、命中率和 Prefill 服务能力。TPOT 常按（端到端时长−TTFT）÷（输出 token 数−1）统计，至少需要两个输出 token。\n\nTPOT 高先查活跃 batch、历史 KV 读取、Prefill 插队、抢占重算和每层通信。流式输出还要查相邻响应块的 ITL，尤其是一次返回多个 token 时。"
    },
    {
      "question": "长文本服务何时值得做 Prefill/Decode 分离？",
      "answer": "长 Prefill 会占用 GPU，阻塞已有流式请求。先试分块和 token 预算。若 TTFT 与 TPOT 目标长期冲突，可拆成独立 P/D 池，各自选并行度和副本数。\n\n额外成本来自两侧排队、KV 传输、格式重排及 KV 生命周期管理。普通 GQA 的整条 KV 字节数约为 2×层数×输入长度×KV 头数×头维×元素字节数，按实际传输分片和复用情况折算。再用链路有效吞吐估算交接时间，比较同资源下满足两项 SLO 的 goodput。"
    },
    {
      "question": "FlashAttention 省下什么？单 token Decode 还能从哪里提速？",
      "answer": "分块读取 Q/K/V，在线维护 softmax 最大值、分母和加权和，避免把完整注意力分数与概率矩阵反复写回 HBM。标准稠密 Prefill 的乘加复杂度仍随长度平方增长。\n\n单 token Decode 的分数矩阵只有一行，长历史的 KV 搬运和并行度更关键。可按 KV 范围并行算局部结果，再用 LSE 合并，配合分页访问、GQA 复用或 KV 量化。"
    },
    {
      "question": "TP、PP、EP 怎么取舍？",
      "answer": "TP 拆层内张量，适合高速互联域内分摊大矩阵，但每层有归约。PP 按层分段，减少跨段通信频率，需要足够的独立 micro-batch 填流水线。EP 分布 MoE 专家，主要代价是 token 分发、回收和专家负载不均。\n\n先满足权重、KV 和临时工作区的容量，在真实拓扑上测关键路径。分开比较单请求延迟、目标并发下的吞吐和最慢 rank，避免只按卡数选并行方式。"
    },
    {
      "question": "NCCL 如何利用 PCIe、NVSwitch、RDMA？怎样估实际通信时间？",
      "answer": "先查 GPU 间 P2P、NVLink/NVSwitch 连接，以及 GPU 到网卡的 PCIe 根和 NUMA 亲和性。跨机看 RDMA 与 GPUDirect 路径是否可用，还要考虑多卡共享 NIC、跨交换机带宽和链路拥塞。\n\n400 Gb/s 的单口理论单向带宽约 50 GB/s。若 p 卡用 Ring All-Reduce，每卡发送约 2(p−1)S/p 字节。用该字节数除以可用链路带宽，再加启动、同步与路径冲突，得到粗估。用同消息大小的 NCCL Tests 对照，区分算法带宽和按通信量折算的 busbw。"
    },
    {
      "question": "每天一千万请求的模型服务怎样估容量和设计请求路径？",
      "answer": "日均约 116 req/s。规划要用峰值到达率、输入输出长度分布、缓存命中和突发持续时间。比如峰值 500 req/s、平均输出 200 token，稳态仅 Decode 就要约 10 万输出 token/s。用目标延迟下的实测单副本能力估算实例数，另留故障和突发余量。\n\n请求经过限流和鉴权、按模型与前缀路由、引擎组批、流式返回。多租户要有 token 预算、公平调度、超时和取消。长短请求分池或分级调度，压测重点看 P99 和 SLO 内成功率。"
    },
    {
      "question": "如何处理扩缩容、实例故障和 OOM？",
      "answer": "按积压 token、可用 KV、TTFT 和 ITL 综合扩缩，给模型拉起与预热留时间。扩容实例就绪后再接流量，缩容先停止分流并排空。故障按副本组隔离，已开始流式输出的请求要有断点或明确的重试语义，避免重复返回。\n\nOOM 先区分加载权重峰值、KV 用尽、工作区和显存碎片。限制上下文、并发与每步 token 预算，调整 KV 配额、并行度或精度，再在边界长度上复测。"
    },
    {
      "question": "RAG 为什么做混合检索？短 Query 怎么处理，ES 和向量库怎么选？",
      "answer": "BM25 擅长实体、缩写和精确术语，向量召回补同义表达与语义匹配。两路并行检索后，可用 RRF 按名次融合，再做去重、权限过滤与重排。短 query 缺上下文，优先保留原词，结合会话补全或做实体消歧，必要时让用户澄清。\n\nElasticsearch 本身支持词法和向量检索。是否单独部署向量库要看索引规模、过滤选择性、增量更新、延迟和运维成本。用同一标注集比较 Recall@K、排序质量、最终回答命中和 P95。"
    },
    {
      "question": "Spring Bean 生命周期有哪些关键节点？循环依赖为什么有时能解决？",
      "answer": "常见单例路径是实例化、属性注入、Aware 回调、初始化前处理、初始化回调、初始化后处理与代理暴露。关闭容器时再调用相应销毁回调。@PostConstruct 通常由后处理器在初始化前处理阶段触发。\n\n开启循环引用支持时，部分单例的 setter 或字段注入环可通过提前暴露引用解决。构造器环在对象实例化前就互相需要，通常会失败。代理包装和作用域还会引入限制，优先拆分职责或延迟解析依赖。"
    },
    {
      "question": "一个推理系统的可观测性要覆盖哪些层？",
      "answer": "入口统计成功率、限流、P95/P99 TTFT 与 ITL。调度器记录等待和运行请求、每步 token、KV 占用、命中、抢占与重算。执行层按模型和 rank 看前向时间、HBM、通信、功耗与错误。\n\n让请求 trace 贯通检索、路由、P/D 交接和流式返回。用阶段 span 定位慢路径，再从实例和时间窗进入 GPU 时间线。请求 ID 放在 trace 或日志里，避免高基数指标。"
    },
    {
      "question": "反转单链表如何写？有并发读写时怎么保证安全？",
      "answer": "独占访问时，用 prev、cur、next 三个指针。每次先保存后继，再改 cur.next 指向 prev，推进到下一节点，最后返回 prev。时间 O(n)，额外空间 O(1)。\n\n并发下，原地逐条反转会让读者看到中间态。简单做法是所有访问方都遵守同一把读写锁，反转期间持写锁。读多写少时可以复制出反转链表再原子发布新头，旧读者退出后再回收旧链。仅原子替换头指针无法保护正在原地修改的内部链接。"
    }
  ]
});

interviewRounds.push({
  "id": "printer-xhs-1",
  "author": "打印机会说话没人感到奇怪",
  "company": "小红书",
  "role": "AI Infra",
  "series": "printer-xhs",
  "order": 1,
  "title": "一面",
  "keywords": [
    "TP 切分",
    "PPO",
    "FlashAttention",
    "ZeRO"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6a2e4a2700000000350228c8"
    },
    {
      "label": "Megatron 并行策略",
      "url": "https://docs.nvidia.com/nemo/megatron-bridge/latest/parallelisms.html"
    },
    {
      "label": "DistServe 的 P/D 配置",
      "url": "https://arxiv.org/abs/2401.09670"
    },
    {
      "label": "PPO 论文",
      "url": "https://arxiv.org/abs/1707.06347"
    },
    {
      "label": "TRL 的语言模型 PPO 训练流程",
      "url": "https://huggingface.co/docs/trl/main/ppo_trainer"
    },
    {
      "label": "FlashAttention",
      "url": "https://arxiv.org/abs/2205.14135"
    },
    {
      "label": "FlashAttention-2 论文",
      "url": "https://arxiv.org/abs/2307.08691"
    },
    {
      "label": "DeepSpeed ZeRO 论文",
      "url": "https://arxiv.org/abs/1910.02054"
    },
    {
      "label": "PyTorch FSDP2",
      "url": "https://docs.pytorch.org/docs/main/distributed/fsdp.fully_shard.html"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    },
    {
      "label": "PyTorch 量化感知训练",
      "url": "https://pytorch.org/blog/quantization-aware-training/"
    },
    {
      "label": "AWQ 论文",
      "url": "https://arxiv.org/abs/2306.00978"
    }
  ],
  "questions": [
    {
      "question": "MHA 的输入、QKV 和输出投影怎么做张量并行？",
      "answer": "设 X 为 [T,h]，p 张卡按完整 head 切分普通 MHA。经典 TP 中输入在组内复制，每卡用 Q、K、V 各自的一段输出通道，得到三个 [T,h/p] 张量，独立算本地头的 Attention。输出投影按输入通道切成 [h/p,h]，各卡的结果是 [T,h] 部分和，All-Reduce 后恢复完整输出。这里按 Y=XW 的乘法顺序写矩阵。"
    },
    {
      "question": "MLP 的第一层是 [h,4h]，为什么两层中间通常不用通信？",
      "answer": "每卡拿第一层的 [h,4h/p] 纵向分片，算出 [T,4h/p]，本地做逐元素激活。第二层 [4h,h] 恰好按输入通道切成 [4h/p,h]，直接吃对应分片。末尾只需归约各卡部分和。若用 PyTorch Linear 的存储顺序 [out,in]，上述权重形状要转置。"
    },
    {
      "question": "Prefill 与 Decode 各在做什么？为什么把 P/D 分开部署？",
      "answer": "Prefill 一次处理多行输入，写入历史 KV 并产生首 token 所需的 logits。Decode 每条序列每步通常前进一个 token，反复读权重和 KV。长 Prefill 插进同一批容易抬高流式输出间隔。拆开后可独立设置并行度、batch 和实例数，代价是跨实例 KV 传输、额外排队和两边的容量配平。"
    },
    {
      "question": "PPO 训练大模型时，rollout、奖励、优势和更新怎么串起来？",
      "answer": "先冻结当前采样版本，用 prompt 生成 response，保存每个生成 token 的旧策略 log-prob 和有效位置。用奖励模型或规则给轨迹打分，常用参考模型约束策略漂移，Critic 估值后计算回报与优势。更新时算新旧策略的概率比 r，最大化 min(rA, clip(r,1−ε,1+ε)A)，并拟合价值目标。完成若干小批更新后刷新采样权重。"
    },
    {
      "question": "Rollout 慢，怎样判断瓶颈在推理、奖励还是同步？",
      "answer": "给生成、奖励、重算 log-prob、训练和权重同步分别计时，统计每个阶段最慢 rank 与平均值的差。生成侧看有效输出 tokens/s、尾部长度和 KV 占用。单个长样本卡住一批时，优先按长度分桶或动态调度。若异步流水引入策略滞后，还要追踪 rollout 权重版本和新旧 log-prob 偏差。"
    },
    {
      "question": "做推理和训练性能分析，工具分别看什么？",
      "answer": "PyTorch Profiler 把 Python 调用和算子、内存事件关联起来。Nsight Systems 看 CPU 发射、GPU kernel、通信和空闲段的时间线，Nsight Compute 深挖单 kernel 的访存事务、利用率、寄存器和 stall。先预热、固定负载，再以设备事件或同步后的墙钟时间衡量关键路径。"
    },
    {
      "question": "FlashAttention 里 Q/K/V 在哪儿，为什么比普通 Attention 少搬数据？",
      "answer": "Q/K/V 的主数据仍放显存，kernel 把当前块搬到片上共享内存和寄存器。每轮只计算一小块 QKᵀ，维护行最大值、指数和与对 V 的加权和，换分块时重新缩放。完整的 L×L 分数和概率矩阵无需写回 HBM，主干运算仍是精确的稠密 Attention。"
    },
    {
      "question": "FlashAttention-2 怎么改进第一代的分工？",
      "answer": "FA2 增加按 Query 块的并行度，短 batch 或少头时也能调动更多线程块。块内让不同 Warp 负责不同的 Q 行，复用 K/V，减少为合并同一输出行而经过共享内存的通信。还把部分归一化留到最后完成，减少非矩阵乘操作。具体加载顺序取决于前后向和 kernel 版本。"
    },
    {
      "question": "DeepSpeed ZeRO 与 PyTorch FSDP 分别切掉哪些显存？",
      "answer": "ZeRO-1 切优化器状态，ZeRO-2 再切梯度，ZeRO-3 再切参数。FSDP 的全分片模式也切参数、梯度和优化器状态。模块计算前 All-Gather 参数，梯度通过 Reduce-Scatter 回到各卡。前向后若立即重新分片，反向前可能需再收齐，显存峰值与通信量受分片粒度和预取控制。"
    },
    {
      "question": "Pipeline Parallelism 的气泡怎么产生、怎么减小？",
      "answer": "流水线刚启动时后段没有数据，快结束时前段没有新任务。理想的纯前向流水线中，p 个等时 stage 处理 m 个微批，空闲比例为 (p−1)/(m+p−1)。用更多可独立推进的微批填槽，并按真实耗时重新分层。微批过小又会降低 GEMM 效率，需连同收发和排队一起测。"
    },
    {
      "question": "GPU 层次存储分别适合放什么？",
      "answer": "线程把频繁访问的标量和累加值放寄存器，Block 用共享内存交换可复用的 tile。L1/L2 缓存帮助复用访问过的数据，显存放权重、KV 和大张量。每线程的 local memory 有私有地址语义，实际可能落在设备内存并经缓存访问。高寄存器压力会限制驻留并行度，溢出还会增加读写。"
    },
    {
      "question": "QAT 和 AWQ 的区别是什么？各怎么验证？",
      "answer": "QAT 在训练前向模拟量化和反量化，让权重通过更新适应误差，反向常用直通估计。经典 AWQ 是训练后的低比特权重量化，根据校准激活找重要通道并搜索等价缩放，通常保留高精度激活。要核对伪量化和真实 kernel 的一致性，再测任务质量、显存与各 batch 下的速度。"
    }
  ]
});

interviewRounds.push({
  "id": "xiaye-ali-1",
  "author": "xiaye",
  "company": "阿里巴巴",
  "role": "AI Infra",
  "series": "xiaye-ali",
  "order": 1,
  "title": "一面",
  "keywords": [
    "vLLM",
    "连续批处理",
    "GPU 利用率",
    "多模态"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6ab380b2000000001a02188c"
    },
    {
      "label": "vLLM 进程与引擎架构",
      "url": "https://docs.vllm.ai/en/latest/design/arch_overview/"
    },
    {
      "label": "vLLM 调度优化文档",
      "url": "https://docs.vllm.ai/en/latest/configuration/optimization/"
    },
    {
      "label": "vLLM 数据并行",
      "url": "https://docs.vllm.ai/en/latest/serving/data_parallel_deployment/"
    },
    {
      "label": "vLLM 前缀缓存设计",
      "url": "https://docs.vllm.ai/en/latest/design/prefix_caching/"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    },
    {
      "label": "CUDA 访存与性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    }
  ],
  "questions": [
    {
      "question": "同时来了很多请求，vLLM 在哪些环节实现并发？",
      "answer": "服务前端接收、校验和分词，给每条请求分配唯一标识，再交给引擎。引擎维护等待与运行队列，每轮按 token 预算、可用 KV 块和调度策略选出一批工作。执行器分发到模型 worker，采样结果按请求标识回传，前端增量解码并输出。客户端连接数、活动序列数和本步 token 数是三个不同量。"
    },
    {
      "question": "Continuous Batching 怎么加入新请求、移除旧请求？",
      "answer": "每次迭代根据结束条件、取消和资源余量调整批次。完成的请求释放块引用，其他请求继续。新请求先处理尚未命中的输入，长输入可分块与已有 Decode 拼批，达到输入边界后开始生成。后端用每条序列的长度、位置和块表隔离上下文。"
    },
    {
      "question": "调度决定之后，实际的数据怎样流过 CPU 和 GPU？",
      "answer": "CPU 侧确定本轮请求、token、位置及 KV 槽位。设备侧准备对应的输入及元数据，权重和活跃 KV 通常常驻显存。GPU 执行 embedding、Attention、MLP、跨卡通信和采样。新的 K/V 写到指定槽位，输出 token ID 与完成状态交给后处理。启用异步调度时，有些步骤可以和下一轮准备重叠。"
    },
    {
      "question": "推理引擎作为 Python 包和作为在线服务有什么差别？",
      "answer": "直接调用库时，调用方负责进程生命周期、输入组织和结果消费。引擎内部也可能启动子进程。作为服务时，协议层还要做并发接入、流式返回、超时、取消和背压。网络开销与队列都会计入用户延迟，单独测 generate() 的时间只能回答其中一部分。"
    },
    {
      "question": "并发调用时怎么保证线程安全，避免结果串到其他请求？",
      "answer": "给每个请求独立 ID、输出队列和结束状态。由引擎或指定事件循环统一更新调度队列、块引用和采样状态，跨线程经线程安全的队列转交。取消和正常完成竞争时只执行一次清理，回传前校验请求仍有效。直接共享同步推理对象前要确认 API 的并发约定。"
    },
    {
      "question": "GPU 利用率一会儿满、一会儿掉到零，怎么找原因？",
      "answer": "把请求到达、分词、等待队列、本轮 token 数和 CUDA 时间线对齐。没排队可能是流量不足。有请求却没有 kernel 时查 CPU 预处理、调度和同步。多卡同时等某一 rank 时查负载倾斜和通信。最后再看具体 kernel 受带宽、算力还是小 shape 限制，平均利用率掩盖了这些差异。"
    },
    {
      "question": "8 卡跑一个模型和 8 张卡各跑一个副本，怎么比较？",
      "answer": "先明确第一种是 TP8 还是 PP8。以 TP8 为例，一个请求的矩阵在多卡协作，能摊分权重，但每层有归约和同步。8 个单卡副本能并行服务不同请求，每卡都要放完整权重和本地 KV。模型能单卡装下且排队主导时可优先测副本扩容，单请求容量或延迟不达标时再测 TP。"
    },
    {
      "question": "哪种 8 卡方案的吞吐更高，如何做公平实验？",
      "answer": "固定模型、精度、输入输出长度、请求到达过程和总卡数，先测单请求，再逐级增压。对比给定 P95 TTFT、TPOT 下的有效吞吐，并记录每个副本的 KV 命中、抢占、队列和 TP 的通信等待。入口负载不均、不同副本重复缓存同一前缀，都可能让多副本的扩展效率下降。"
    },
    {
      "question": "多模态请求和纯文本请求在调度与缓存上有什么区别？",
      "answer": "图片和视频先解码、预处理，经视觉编码器得到特征，再按模型要求插入 token 序列或参与跨模态注意力。分辨率、帧数和视觉序列长度影响 CPU 预处理、显存与排队。调度要计入编码器预算和视觉 token，复用缓存还要校验媒体内容及处理参数，单看文字相同可能错误命中。"
    }
  ]
});

interviewRounds.push({
  "id": "banxia-baidu-nonbase-1",
  "author": "半夏不是仲夏",
  "company": "百度",
  "role": "Infra（非基模）",
  "series": "banxia-baidu-nonbase",
  "order": 1,
  "title": "一面",
  "keywords": [
    "前缀路由",
    "HiCache",
    "PD 分离",
    "推理优化"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合记",
      "url": "https://www.xiaohongshu.com/explore/6a901245000000002903d097"
    },
    {
      "label": "Dynamo 路由策略",
      "url": "https://docs.nvidia.com/dynamo/dev/knowledge-base/modular-components/router/router-design"
    },
    {
      "label": "vLLM 前缀缓存设计",
      "url": "https://docs.vllm.ai/en/latest/design/prefix_caching/"
    },
    {
      "label": "DistServe 的 P/D 配置",
      "url": "https://arxiv.org/abs/2401.09670"
    },
    {
      "label": "SGLang HiCache 分层设计",
      "url": "https://www.lmsys.org/blog/2025-09-10-sglang-hicache/"
    },
    {
      "label": "Mooncake 论文",
      "url": "https://arxiv.org/abs/2407.00079"
    },
    {
      "label": "Mooncake 作为 HiCache L3",
      "url": "https://github.com/kvcache-ai/Mooncake/blob/main/docs/source/deployment/integrations/sglang/hicache-quick-start.md"
    },
    {
      "label": "vLLM 调度优化文档",
      "url": "https://docs.vllm.ai/en/latest/configuration/optimization/"
    },
    {
      "label": "SGLang 动态分块流水线",
      "url": "https://www.lmsys.org/blog/2026-01-15-chunked-pipeline/"
    },
    {
      "label": "vLLM 投机解码接受率指标",
      "url": "https://docs.vllm.ai/en/latest/features/speculative_decoding/acceptance_metrics/"
    },
    {
      "label": "DeepSeek-V3.2-Exp 与 DSA",
      "url": "https://huggingface.co/deepseek-ai/DeepSeek-V3.2-Exp"
    }
  ],
  "questions": [
    {
      "question": "前缀路由根据什么信息选实例？为什么命中率高也可能慢？",
      "answer": "先用 token 前缀和模型、适配器等必要上下文查各实例可复用的缓存块，再估计未命中输入的 Prefill、排队和 KV 拉取耗时。高命中实例可能已成为热点，其他实例重算反而更早出首 token。路由索引会有延迟，到达 worker 后仍需确认缓存实际可用。"
    },
    {
      "question": "前缀 KV 复用的边界在哪？能复用任意相同文本片段吗？",
      "answer": "标准因果模型每个位置的 K/V 都依赖之前的上下文。文本中间一次修改就可能让后面的 KV 失效，通常只能直接复用从头连续匹配的部分。边界还要满足 tokenizer、模板、位置编码、模型版本和页对齐。命中节省前缀本身的计算，生成新 token 时仍要访问可见历史。"
    },
    {
      "question": "为什么做 P/D 分离？怎样证明新的瓶颈在通信？",
      "answer": "长 Prefill 会占住计算资源，干扰已有 Decode 的输出节奏。分离后可以独立配置两侧资源，但要交接 KV。先对照同卡数、同流量的混部与分离部署，再给排队、前向、KV 准备、传输和 D 接收就绪分别打点。固定计算量改变链路带宽或传输字节，若关键路径上的等待随之变化，才支持通信归因。"
    },
    {
      "question": "Mooncake 与 SGLang HiCache 怎样组合？L1、L2、L3 分别放什么？",
      "answer": "HiCache 按层次管理前缀状态。L1 是 GPU 上可供算子直接读取的 KV，L2 一般是主机内存，L3 可接分布式存储，例如 Mooncake Store。命中下层后要预取并恢复计算所需的布局。Mooncake 的 Transfer Engine 也能承担 P/D 的数据传输，缓存存储与传输通道是两个不同职责。"
    },
    {
      "question": "什么时候把 KV 从快层下沉，什么时候直接重算？",
      "answer": "对每个块估计复用概率、重算成本、读写开销和它挤占的快层容量。多次复用的长前缀适合保留，短而冷的请求可以只留短期副本。读时比较排队、链路传输和恢复布局带来的额外等待，与从上一次可用前缀开始重算的时间。并行预取时只算无法隐藏的部分。"
    },
    {
      "question": "Chunked Prefill 的 chunk 和 KV page 大小如何联调？",
      "answer": "Chunk 决定一轮安排多少新增输入，page 决定缓存分配和命中的粒度。chunk 过大会拉长 Decode 等待，过小会增加调度与小 kernel 开销。page 过大浪费尾部空间且可能减少可复用前缀，过小则增加块表和传输描述符。先满足后端对齐，优先测 page 整数倍的 chunk，再扫真实长度和命中率下的 TTFT、ITL、碎片与吞吐。"
    },
    {
      "question": "SGLang 和 vLLM 所说的动态分块是同一件事吗？",
      "answer": "要先问动态调整的目标。vLLM 常见分块调度先满足 Decode，再用本轮剩余 token 预算推进 Prefill。SGLang 的动态 Chunked Pipeline 路径还会依据历史长度和预测耗时调整切块，使各段占用流水线的时间接近。前者关注单轮资源分配，后者重点降低跨 stage 等待，需结合实际版本和配置比较。"
    },
    {
      "question": "如果使用索引 Top-k，怎样判断它真的减少了计算？",
      "answer": "原帖没有明确索引类型。按稀疏注意力来答，先用轻量 indexer 给候选历史位置打分，只对选出的 k 个位置算完整注意力。重计算部分从每个查询访问 L 个位置变成约 k 个，但索引、Top-k、离散搬运和跨卡合并也要计时。对照稠密基线，同时测时延、召回及任务质量。"
    },
    {
      "question": "给 Agent 配了 Skill，为什么仍然会编造结果？",
      "answer": "Skill 提供流程和知识，工具是否执行、输出是否支持结论还要逐步验证。把关键动作做成有输入输出约束的工具，保留调用记录、版本和可检查的结果。缺少来源或校验未通过时显式返回未验证。对高风险结论用独立测试或人工抽验。"
    },
    {
      "question": "自动化评测和手工结果差很多，从哪里查？",
      "answer": "挑出结论相反的同一批样本，固定数据版本、模板、模型、采样参数和随机性。逐级比较原始输出、解析后的答案与评分结果，检查截断、重试、超时和分母。再让多人盲评边界样本，估计标注分歧，分任务报告差异并回归修订后的评分器。"
    },
    {
      "question": "INT8 量化、结构化稀疏和非结构化稀疏各省什么？",
      "answer": "INT8 降低元素位宽，是否加速还看激活精度、缩放和硬件 kernel。结构化稀疏按行、通道、块或固定模式剪枝，例如支持的 2:4 模式可用专用稀疏指令。非结构化稀疏允许任意位置为零，更灵活，但压缩索引、解码与负载不均都会吃掉收益。"
    },
    {
      "question": "投机解码的接受率很低，怎么提高实际收益？",
      "answer": "先核对分词、位置、草稿与目标的对齐和正确验收，再按任务与第几个草稿位置看条件接受率。首位就差时排查上下文输入和草稿训练分布，越往后掉得快则缩短草稿或动态选择验证长度。最后按每轮总耗时除以实际输出 token 数比较速度，防止只靠减少验证位置抬高接受率。"
    }
  ]
});

interviewRounds.push({
  "id": "banxia-baidu-nonbase-2",
  "author": "半夏不是仲夏",
  "company": "百度",
  "role": "Infra（非基模）",
  "series": "banxia-baidu-nonbase",
  "order": 2,
  "title": "二面",
  "keywords": [
    "SGLang",
    "RadixAttention",
    "DP Attention",
    "索引共享"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合记",
      "url": "https://www.xiaohongshu.com/explore/6a901245000000002903d097"
    },
    {
      "label": "SGLang 调度器",
      "url": "https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/managers/scheduler.py"
    },
    {
      "label": "SGLang Detokenizer",
      "url": "https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/managers/detokenizer_manager.py"
    },
    {
      "label": "SGLang P/D 分离与引导参数",
      "url": "https://github.com/sgl-project/sglang/blob/main/docs/docs/advanced_features/pd_disaggregation.mdx"
    },
    {
      "label": "SGLang 的 Prefill 交接流程",
      "url": "https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/disaggregation/prefill.py"
    },
    {
      "label": "SGLang 的 Decode 预分配和传输",
      "url": "https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/disaggregation/decode.py"
    },
    {
      "label": "SGLang Radix Cache",
      "url": "https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/mem_cache/radix_cache.py"
    },
    {
      "label": "SGLang 命中长度边界示例",
      "url": "https://github.com/sgl-project/sglang/issues/22935"
    },
    {
      "label": "SGLang DP Attention",
      "url": "https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/layers/dp_attention.py"
    },
    {
      "label": "vLLM MLA 两种计算路径",
      "url": "https://docs.vllm.ai/en/latest/api/vllm/model_executor/layers/attention/mla_attention/"
    },
    {
      "label": "SGLang 稀疏索引共享讨论",
      "url": "https://github.com/sgl-project/sglang/issues/29951"
    }
  ],
  "questions": [
    {
      "question": "SGLang 一条生成请求会经过哪些进程？Detokenizer 负责什么？",
      "answer": "以常见 Python 服务为例，HTTP 前端和 TokenizerManager 接收参数、分词并分配请求 ID，调度进程负责排队、匹配缓存、组批和调用模型执行器。输出 token ID 交给 DetokenizerManager 做增量解码，再按请求 ID 发回服务端响应队列。启用多副本、跳过分词或使用其他入口时，进程布局会变化。"
    },
    {
      "question": "没有新请求时，各个进程在做什么？事件循环如何工作？",
      "answer": "前端事件循环等待网络和结果消息，反分词进程等待输出批次。调度器每轮接收请求和控制消息、处理队列、挑选 batch、执行并更新结果。没有可运行 batch 时还可能轮询在途 KV、检查超时或维护缓存。具体配置可以让空闲调度器阻塞等待或短暂休眠，不能从 CPU 占用直接推断 GPU 在跑模型。"
    },
    {
      "question": "P/D 分离后，Prefill 和 Decode 实例分别收到什么？",
      "answer": "典型路由会把同一请求关联到一组 P、D 实例，用请求标识和 bootstrap 信息把两边对上。P 需要输入 token 或可分词的原始输入与执行参数，D 也需掌握请求长度、输入上下文、采样及停止条件，并准备接收缓存。原始请求走控制链路，大体积 KV 经专用数据通道传输。具体由谁发起握手取决于后端。"
    },
    {
      "question": "P 端如何管理输入 token 与首 token？D 端何时开始生成？",
      "answer": "P 先匹配前缀，按本轮 token 和内存预算把未命中后缀分成一次或多次 extend，更新页映射与已计算长度。SGLang 常见 P/D 路径由 P 在最后一段产生首个输出 token。D 预留 KV 空间，接收所需块、首 token 和长度等元数据，确认数据就绪后进入 Decode。传输中的缓存要保留引用，失败或取消时两端都要回收。"
    },
    {
      "question": "RadixTree 是怎样找到最长公共前缀的？",
      "answer": "压缩前缀树的一条边可以保存连续多个 token。按下一段开头找到子节点，逐个比较边内 token，完整相等就向下走。若只在边中间匹配，可拆出公共父段。返回沿途可用 KV 的索引与最后命中的节点。分页缓存还要按可复用页边界对齐。"
    },
    {
      "question": "请求命中以后如何进入计算与调度？",
      "answer": "请求记录已命中的物理索引和前缀长度，调度器为命中路径增加引用，避免使用期间被淘汰。只给未命中部分分配新位置，构造能看到已有历史的 extend 批。完成后把符合条件的新块插回缓存树，释放请求引用，之后才按策略淘汰可回收节点。"
    },
    {
      "question": "两个输入完全相同，缓存命中率能达到 100% 吗？",
      "answer": "索引里可能已经有完整前缀，但普通生成还需要最后位置的 logits。只缓存 K/V 时，常见路径最多复用 L−1 个输入 token，其余位置重新计算。若只允许完整页复用，L=128、页长 16 时可用前缀至多 112 个。若缓存了可复用的末位置结果，或统计口径仅看索引匹配，结论会变化。"
    },
    {
      "question": "TP=8 时，MHA 和 MLA 的 KV 为什么有不同程度的冗余？",
      "answer": "MHA 若有 32 个独立 KV 头且沿头均匀分，每卡只需保存 4 个头。典型压缩 MLA 让不同查询头共享同一潜向量与位置分量，普通按头 TP 可能让同一请求的整份压缩 KV 在 8 个 rank 重复保存。这个 8 倍是相对单份压缩缓存的组内总量。还要结合 TP 组、是否启用位置分片和具体布局判断。"
    },
    {
      "question": "DP Attention 怎么减少 KV 复制？和 DCP 有什么区别？",
      "answer": "DP Attention 在注意力层把不同请求分给不同的秩或子组，各自维护其请求的 KV，再按 FFN 和专家层的布局交换激活。DCP 则让多张卡合作处理同一请求的历史 KV 分片。并发充足、单条能放下时可测 DP Attention，少量超长请求或缓存容量压力大时可测 DCP。"
    },
    {
      "question": "Index Share 可以省掉哪一步？复用时有什么前提？",
      "answer": "原帖未指明具体模型，这里按稀疏注意力的索引共享理解。可让前一层算出每个 query 的 top-k 历史位置，后续指定层直接读取索引，跳过重复打分和选取。要保证位置和页映射有效、候选仍满足因果边界，并区分共享位置索引与共享 KV 内容。能否跨层复用取决于模型设计，临时改动要另测质量。"
    }
  ]
});

interviewRounds.push({
  "id": "feng-byte-infra-1",
  "author": "小冯别放弃",
  "company": "字节跳动",
  "role": "AI Infra",
  "series": "feng-byte",
  "order": 1,
  "title": "一面",
  "keywords": [
    "CUDA 行归约",
    "CUDA Graph",
    "Router GEMM",
    "低比特推理"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6a92e9820000000007007873"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    },
    {
      "label": "CUDA 访存与性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "NCCL 与 CUDA Graph 集体语义",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/usage/cudagraph.html"
    },
    {
      "label": "Rollout Routing Replay 论文",
      "url": "https://arxiv.org/abs/2510.11370"
    },
    {
      "label": "verl 的路由记录与回放",
      "url": "https://github.com/verl-project/verl/blob/main/verl/utils/megatron/router_replay_utils.py"
    },
    {
      "label": "cuBLAS 可复现性与计算配置",
      "url": "https://docs.nvidia.com/cuda/cublas/index.html"
    },
    {
      "label": "AWQ 论文",
      "url": "https://arxiv.org/abs/2306.00978"
    },
    {
      "label": "FP8 数值格式",
      "url": "https://arxiv.org/abs/2209.05433"
    },
    {
      "label": "NVIDIA NVFP4",
      "url": "https://developer.nvidia.com/blog/introducing-nvfp4-for-efficient-and-accurate-low-precision-inference/"
    }
  ],
  "questions": [
    {
      "question": "手写 FP16 的 1000×1000 逐行最大值，线程怎么分配？",
      "answer": "先用一行一个 Block，启动 1000 个 Block，每块 256 个线程。线程 t 依次读 t、t+256、t+512、t+768，列越界时跳过。把最大值初始化为负无穷，线程先归约自己的元素，再做块内归约。输出一行一个值。",
      "example": {
        "text": "示例限定连续存储、有限输入，每块恰好 256 个线程。需要传播 NaN 时应另处理其语义。",
        "code": {
          "caption": "CUDA 行最大值的共享内存版本",
          "text": "__global__ void row_max(const half* x, half* y) {\n    __shared__ float part[256];\n    int row = blockIdx.x, t = threadIdx.x;\n    float v = -CUDART_INF_F;\n    for (int c = t; c < 1000; c += blockDim.x)\n        v = fmaxf(v, __half2float(x[row * 1000 + c]));\n    part[t] = v;\n    __syncthreads();\n    for (int d = 128; d > 0; d >>= 1) {\n        if (t < d) part[t] = fmaxf(part[t], part[t + d]);\n        __syncthreads();\n    }\n    if (t == 0) y[row] = __float2half(part[0]);\n}"
        }
      }
    },
    {
      "question": "为什么不用每行 1000 个线程？共享内存和 SM 调度怎么权衡？",
      "answer": "256 个线程组成 8 个完整 Warp，每线程最多读 4 个数，连续 lane 访问连续列。先做 Warp shuffle，再把 8 个结果写进共享内存，可减少全块屏障次数。SM 根据线程、寄存器和共享内存余量驻留多个 Block，无法假定第 i 行固定落到第 i 个 SM。用 128、256、512 三档实测再选。"
    },
    {
      "question": "TP 打开 CUDA Graph 后卡死，先判断卡在 CPU 还是 GPU 的哪一步？",
      "answer": "同一输入对照单卡和多卡、eager 和 graph 四组。每个 rank 记录图分桶、回放序号、collective 类型和张量形状，再比对 GPU 时间线与最后完成的 event。host 已经发起调用只表示提交成功。若某个 rank 少进入一次 collective，优先沿动态分支和 batch 选择回溯。"
    },
    {
      "question": "怎么用同步标记定位卡死，又避免把原来的时序隐藏掉？",
      "answer": "在同一 stream 的可疑区间前后各记一个事件，用查询区分是否真的完成。跨流依赖要显式 wait。每个标记带上 rank、迭代号和阶段，避免上轮状态被误读。先用低干扰标记缩小范围，再在最小复现里逐段同步，最后撤掉诊断同步重跑。"
    },
    {
      "question": "Router Replay 在强化学习中解决什么问题？",
      "answer": "同一输入在采样与训练引擎中可能因为数值误差而选到不同专家，尤其在 Top-k 边界很近时。回放 rollout 记录的逻辑专家 ID，使重算沿原路径执行，能减小这类 log-prob 偏差。要在回放覆盖之前记录原生路由的差异，否则只会观测到被强制对齐后的结果。"
    },
    {
      "question": "小 M 的 Router GEMM 为何容易不稳定？关掉 Split-K 后怎样选核和回退？",
      "answer": "M 对应当前 token 行数。M 小时可并行的输出块少，Split-K 通过拆归约轴增加并行度。若多个部分和用无固定次序的浮点原子累加，结果可能抖动。可先测单 K 分区、固定规约树，再调整 M/N Tile、Warp 数和流水级数。没有合格配置时退到经过验证的高精度确定性路径，并复测 Top-k 一致率。"
    },
    {
      "question": "只量 FFN 的 W4A16 和 MTP 同时启用，怎么把收益拆开？",
      "answer": "跑原精度、仅 FFN W4A16、仅 MTP、两者同时开四组，保持模型、流量、精度目标和硬件一致。W4A16 重点看 FFN 的读权重与解包，MTP 看每轮实际产出及验证耗时。比较两组各自和组合的 TPOT、吞吐、质量，若组合改变了验证批形状或接受长度，两个加速比不能直接相乘。"
    },
    {
      "question": "国产卡适配 FP8 或 FP4 要确认哪些能力？",
      "answer": "先看设备能否原生执行目标格式的矩阵乘，再查打包、缩放粒度、累加精度和算子接口。FP8 的 E4M3 与 E5M2 在精度和范围上不同，NVFP4 的典型方案用 E2M1、每 16 个值共享 E4M3 scale，并配合全局缩放。若后端需要先展开到高精度，必须把转换、访存和布局成本算进实际收益。"
    }
  ]
});

interviewRounds.push({
  "id": "feng-byte-infra-2",
  "author": "小冯别放弃",
  "company": "字节跳动",
  "role": "AI Infra",
  "series": "feng-byte",
  "order": 2,
  "title": "二面",
  "keywords": [
    "Router Replay",
    "确定性算子",
    "异步调度",
    "二分答案"
  ],
  "sources": [
    {
      "label": "原帖 · 二面",
      "url": "https://www.xiaohongshu.com/explore/6a9c4594000000002502caa2"
    },
    {
      "label": "Rollout Routing Replay 论文",
      "url": "https://arxiv.org/abs/2510.11370"
    },
    {
      "label": "verl 的路由记录与回放",
      "url": "https://github.com/verl-project/verl/blob/main/verl/utils/megatron/router_replay_utils.py"
    },
    {
      "label": "cuBLAS 可复现性与计算配置",
      "url": "https://docs.nvidia.com/cuda/cublas/index.html"
    },
    {
      "label": "Triton GEMM 与自动调优",
      "url": "https://triton-lang.org/main/getting-started/tutorials/03-matrix-multiplication.html"
    },
    {
      "label": "NCCL 与 CUDA Graph 集体语义",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/usage/cudagraph.html"
    },
    {
      "label": "CUDA Graph 捕获约束",
      "url": "https://docs.nvidia.com/dl-cuda-graph/latest/cuda-graph-basics/constraints.html"
    },
    {
      "label": "DeepEP 的 dispatch / combine",
      "url": "https://github.com/deepseek-ai/DeepEP"
    }
  ],
  "questions": [
    {
      "question": "Router Replay 记录哪些数据？怎样验证数据没有错位？",
      "answer": "至少记录样本标识、有效 token 边界、MoE 层序和每个位置选中的逻辑专家 ID。采样与训练的 packing 或 TP/EP 布局可能不同，先按样本和原始位置恢复，再映射到本地 rank。用短长混合、padding、跨微批重排和末 token 边界做 round-trip 测试。"
    },
    {
      "question": "哪些指标能证明回放真正改善了训推一致性？",
      "answer": "先在相同权重、相同 token 上比较原生路由与记录路由，按层统计 Top-k 集合重合、完整匹配率和分数边界。再比较回放前后的 log-prob 误差分位、训练与采样策略的 KL、PPO ratio 尾部和 clip fraction。还要计入路由记录传输开销与整步时间。"
    },
    {
      "question": "TP 和 EP 分别从哪里引入非确定性？",
      "answer": "TP 把矩阵或归约拆到多张卡，规约树或分片布局变化会改变浮点累加次序。EP 会重排 token，专家收到的 M 变化会触发不同 kernel，多个专家结果的合并顺序也可能改变。先固定路由和输入，再逐步恢复跨卡分片、动态选核与异步重叠，观察哪一步开始偏离。"
    },
    {
      "question": "Router GEMM 怎么做动态配置，哪些情况触发 fallback？",
      "answer": "按设备、dtype、真实 M/N/K、stride、对齐和确定性要求建检索键。先筛掉越界、工作区超限或不满足确定性的候选，再在典型 M 桶离线测速。缓存配置以避免关键路径上临时调优。遇到桶外形状、未支持的尾块或精度回归时，回退到安全配置或已验证的库实现。"
    },
    {
      "question": "Decode 中 CPU 与 GPU 最容易在哪里互相等待？",
      "answer": "CPU 侧组 batch、准备页表和采样参数，GPU 执行前向、通信和采样。CPU 过早取设备结果、每轮全局同步、重复分配和同步拷贝都会打断流水。让调度先准备不依赖上轮 token 的工作，必要的数据依赖通过设备事件或异步输出队列交接。"
    },
    {
      "question": "双缓冲、多 Stream 和 Event 如何防止被覆盖？",
      "answer": "准备两组可重复使用的输入和输出缓冲。拷贝流写入槽 i 后记录 ready，计算流等待 ready 再消费并记录 done。生产者复用该槽之前等待 done，若还有 D2H 读取，也要等最后一个读者结束。图回放时保证每张图绑定的地址稳定，必要时按槽分别捕获。"
    },
    {
      "question": "TP 通信与计算如何重叠，什么情况下反而会变慢？",
      "answer": "把有独立依赖的操作安排到不同 stream，按 tile 或微批让已经就绪的部分提前计算。当前层输出若仍依赖所有参与 rank 的归约结果，就不能越过该依赖。若通信 kernel 与计算争抢 SM、HBM，或切得太碎导致启动次数上升，时间线虽然重叠，整轮也可能更慢。"
    },
    {
      "question": "TP + CUDA Graph 偶发 hang 怎样做最小复现和回归？",
      "answer": "保留原始 GPU 顺序、通信组、图分桶、张量形状、stream 依赖和回放次序，逐步替换掉无关的模型层。先保留一个问题 collective 及其前后写读，再对照单流、双流与 eager。回归覆盖重复 replay、大小批切换、空 rank 和取消，设超时并检查各 rank 输出与完成序号。"
    },
    {
      "question": "手撕二分答案时，怎样写一个稳妥的通用模板？",
      "answer": "原帖只记得题型。若目标是找最小可行整数，先证明可行性随答案从假变真，选一个保证包含解的闭区间，右端点可行。mid 可行就保留它并向左收，否则排除它和左半段。总成本为判定一次的代价乘区间长度的对数。",
      "example": {
        "text": "如果题目允许无解，先验证可行上界。若目标是最大可行值，需相应调整取中点的方向和边界更新。",
        "code": {
          "caption": "最小可行整数",
          "text": "def first_feasible(lo, hi, feasible):\n    if lo > hi or not feasible(hi):\n        return None\n    while lo < hi:\n        mid = lo + (hi - lo) // 2\n        if feasible(mid):\n            hi = mid\n        else:\n            lo = mid + 1\n    return lo"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "feng-byte-infra-3",
  "author": "小冯别放弃",
  "company": "字节跳动",
  "role": "AI Infra",
  "series": "feng-byte",
  "order": 3,
  "title": "三面",
  "keywords": [
    "图回放排障",
    "Triton / CuTe",
    "MoE",
    "确定性反向"
  ],
  "sources": [
    {
      "label": "原帖 · 三面（作者标注含 AI 生成内容）",
      "url": "https://www.xiaohongshu.com/explore/6ac65d920000000018004d3c"
    },
    {
      "label": "NCCL 与 CUDA Graph 集体语义",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/usage/cudagraph.html"
    },
    {
      "label": "CUDA Graph 捕获约束",
      "url": "https://docs.nvidia.com/dl-cuda-graph/latest/cuda-graph-basics/constraints.html"
    },
    {
      "label": "Triton GEMM 与自动调优",
      "url": "https://triton-lang.org/main/getting-started/tutorials/03-matrix-multiplication.html"
    },
    {
      "label": "NVIDIA CuTe DSL",
      "url": "https://docs.nvidia.com/cutlass/latest/media/docs/pythonDSL/cute_dsl_general/dsl_introduction.html"
    },
    {
      "label": "Rollout Routing Replay 论文",
      "url": "https://arxiv.org/abs/2510.11370"
    },
    {
      "label": "DeepEP 的 dispatch / combine",
      "url": "https://github.com/deepseek-ai/DeepEP"
    },
    {
      "label": "FlashAttention 接口约定",
      "url": "https://github.com/Dao-AILab/flash-attention"
    },
    {
      "label": "FlashAttention 反向实现",
      "url": "https://github.com/Dao-AILab/flash-attention/blob/main/csrc/flash_attn/src/flash_bwd_kernel.h"
    },
    {
      "label": "CUDA 访存与性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    }
  ],
  "questions": [
    {
      "question": "在 TP + CUDA Graph 卡死现场，如何确定哪个 rank 停在哪个阶段？",
      "answer": "给输入就绪、图启动、通信前后和输出消费分别记录进度，并区分 host 已提交和 GPU 已完成。逐 rank 比较最后成功的迭代、图编号和 collective 序号。两处标记只能把问题定位到它们之间，若中间跨多个 stream 或包含多次通信，再缩小区间。"
    },
    {
      "question": "同步状态标记本身会不会失真？怎样提高定位精度？",
      "answer": "单个布尔位容易把上次完成当成本次完成，可改用单调递增的轮次和阶段号，并按 rank、stream、缓冲槽分开。GPU 写、CPU 读时要用支持可见性和顺序的机制，如事件确认或正确同步的异步拷贝。分析时把首次设备错误、未发起的任务和等待未满足的依赖分开。"
    },
    {
      "question": "Triton 和 CuTe DSL 写算子时，对线程和数据布局的控制有何不同？",
      "answer": "Triton 常从程序块、张量操作和分片尺寸出发，由编译器把 tile 映射到执行资源。CuTe DSL 以 Shape、Stride、Layout、Copy 和 MMA 的组合表达线程到数据的映射，适合显式安排 NVIDIA 特定硬件的布局和流水线。先按算子瓶颈选抽象，再用生成代码和实测验证。"
    },
    {
      "question": "MoE 一层前向怎么走？Router Replay 插在哪一步？",
      "answer": "Router 先为每个 token 算专家分数并选 Top-k，按所选专家组织 token，专家 FFN 计算后按门控权重合并并还原顺序。Replay 在确定专家 ID 时应用记录的路由，之后再按当前物理分布 dispatch。若只回放 ID，门控权重仍由本次可微计算取得。"
    },
    {
      "question": "EP 的 dispatch 与 combine 要携带什么？",
      "answer": "dispatch 根据逻辑专家到物理 rank 的映射发送对应 token 表示和恢复排列所需的元数据，常按专家重新打包以便 grouped GEMM。combine 把输出送回 token 来源，按原始位置和路由权重合并。若一个 token 发给多个专家，要保证每份贡献正好加一次，并核对权重在哪一步应用。"
    },
    {
      "question": "滑动窗口 Attention 的反向里，dQ 为什么可能不确定？",
      "answer": "同一段 Q 会与窗口内多个 K/V 块相交。若不同线程块按 K/V 分工，都会贡献这部分 Q 的梯度。它们以浮点 atomicAdd 竞争同一 dQ 元素时，写入可串行化，但到达顺序会变，舍入结果也可能变化。窗口头尾还要处理被遮蔽的块和不完整 tile。"
    },
    {
      "question": "怎样让 dQ 按固定顺序累加？同步协议要注意什么？",
      "answer": "一种做法是给每个分块独立工作区，再按固定块号或固定树归约。另一种是对同一 Q 块按预定次序许可贡献写回。滑窗下要只计入真实相交的 K/V 块，保证首个参与者和下一位都能推进，避免等待永远不会执行的块。再检查额外显存、同步和性能损失。"
    },
    {
      "question": "不同卡型上的算子基准怎样比较才公平？",
      "answer": "固定输入 shape 分布、布局、精度、累加方式和误差阈值。预热并排除首次编译，用同一计时边界测多次设备执行，报告中位数和尾部。多卡测试对齐起点并看最慢 rank。分别报实际带宽、有效算力和对应硬件峰值利用率，再用真实流量权重核对端到端收益。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-aliyun-infra-1",
  "author": "momo（薄肌早睡中）",
  "role": "阿里云 · AI Infra",
  "company": "阿里巴巴",
  "series": "momo-aliyun",
  "title": "一面",
  "order": 1,
  "keywords": [
    "MFU",
    "性能诊断",
    "Profiler"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合篇",
      "url": "https://www.xiaohongshu.com/explore/6aa7c3b4000000002b026da4"
    },
    {
      "label": "PyTorch Profiler",
      "url": "https://docs.pytorch.org/docs/stable/profiler.html"
    },
    {
      "label": "Nsight Systems 用户指南",
      "url": "https://docs.nvidia.com/nsight-systems/UserGuide/index.html"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "MFU 很低，先怎样确认指标口径和真实瓶颈？",
      "answer": "MFU=测量区间内有效模型 FLOPs÷（墙钟时间×设备数×每卡匹配精度峰值）。先对齐训练或推理、变长有效 token、MoE 激活专家数、稀疏模式，以及是否计入重计算。再分解数据等待、主机发射、通信、气泡、矩阵乘和非矩阵算子。低并发 Decode 即便 MFU 低，也可能已经接近显存带宽上限。"
    },
    {
      "question": "torch.profiler、Nsight Systems 和 Nsight Compute 怎么配合？",
      "answer": "用 torch.profiler 把耗时映射回模型模块、算子调用与输入 shape。用 Nsight Systems 看整步各流、各 rank 的关键路径，识别 CPU 空档、隐式同步和暴露的 collective。最后用 Nsight Compute 只抓代表性热点，核对 Roofline、访存事务、Tensor Core 利用率、stall 和资源限制。"
    },
    {
      "question": "怎样证明一个热点优化真正提升了整机效率？",
      "answer": "用相同工作负载、预热、频率条件和计时边界复测，比较单步墙钟时间与有效吞吐。若热点原来只占关键路径的 15%，内核快 2 倍，其他开销不变时整步最多快约 1.081 倍。若整步收益很小，检查节省的是已被掩盖的时间，还是新的等待取代了原瓶颈。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-aliyun-infra-2",
  "author": "momo（薄肌早睡中）",
  "role": "阿里云 · AI Infra",
  "company": "阿里巴巴",
  "series": "momo-aliyun",
  "title": "二面",
  "order": 2,
  "keywords": [
    "Bank Conflict",
    "FlashAttention-4",
    "特殊函数吞吐"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合篇",
      "url": "https://www.xiaohongshu.com/explore/6aa7c3b4000000002b026da4"
    },
    {
      "label": "CUDA 最佳实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "NVIDIA 共享内存转置示例",
      "url": "https://developer.nvidia.com/blog/efficient-matrix-transpose-cuda-cc/"
    },
    {
      "label": "CUDA 异步复制与 Swizzle",
      "url": "https://docs.nvidia.com/cuda/archive/13.4.3/cuda-programming-guide/04-special-topics/async-copies.html"
    },
    {
      "label": "CUTLASS SM100 计算与同步",
      "url": "https://docs.nvidia.com/cutlass/4.5.2/media/docs/pythonDSL/mma_docs/tcgen05_programming.html"
    },
    {
      "label": "FlashAttention",
      "url": "https://arxiv.org/abs/2205.14135"
    },
    {
      "label": "FlashAttention-2",
      "url": "https://arxiv.org/abs/2307.08691"
    },
    {
      "label": "FlashAttention-3",
      "url": "https://arxiv.org/abs/2407.08608"
    },
    {
      "label": "FlashAttention-4 第 3 节",
      "url": "https://arxiv.org/html/2603.05451v1"
    },
    {
      "label": "Nsight Compute 性能分析指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "Shared Memory 怎样映射到 Bank？Padding 和 XOR Swizzle 如何消除列冲突？",
      "answer": "对常见 32 个 bank、4 B 一个 word 的架构，bank=(字节地址/4) mod 32，取整除。32×32 的 FP32 数组按列访问，行跨度是 32 个 word，所有线程会访问同一 bank 的不同地址。Padding 到 33 列让 bank 依次轮转。\n\n对 32×32 的标量示例，也可把逻辑列 c 映射为 c XOR (r mod 32)。固定 c 时，每行落到不同 bank，读写双方使用一致的物理映射即可。向量化或 TMA 访问需要按实际事务和布局重新设计。"
    },
    {
      "question": "手撕代码 · 给 32 个线程的读取地址，如何统计 Bank Conflict？",
      "answer": "先约定一次 warp 标量 FP32 读取、地址对齐。对同一 bank 的相同 word 去重，因为读取可以广播。每个 bank 的不同 word 数给出该 bank 要服务的次数。最忙 bank 的计数是冲突度，额外串行轮数约为冲突度减一。若题目要求总重复请求数，口径是各 bank 超过一次的部分之和。",
      "example": {
        "text": "假设一个完整 warp 按列读取 32×32 FP32，冲突度是 32，额外 31 轮。64 位或向量加载先按真实事务拆开再统计。",
        "code": {
          "caption": "按字节地址统计一次标量读取",
          "text": "banks = [set() for _ in range(32)]\nfor addr in active_byte_addresses:\n    word = addr // 4\n    banks[word % 32].add(word)\ndegree = max(map(len, banks))\nextra_rounds = max(0, degree - 1)\nextra_words = sum(max(0, len(b) - 1)\n                  for b in banks)"
        }
      }
    },
    {
      "question": "从 Ampere 到 Hopper、Blackwell，发射与数据搬运如何演进？",
      "answer": "Ampere 用 warp 级 mma.sync 和 cp.async 复制构建流水。Hopper 的 TMA 负责整块异步搬运，WGMMA 按 4 个 warp 协作发射，累加器还在寄存器里。Blackwell 数据中心 SM100 可由选出的线程发起 tcgen05.mma，结果累加到独立 TMEM，再由 epilogue 读取。要区分发射粒度与整块搬运、结果读取的协作粒度。"
    },
    {
      "question": "FlashAttention 1～4 的优化主线是什么？",
      "answer": "FA1 用分块和 online softmax 消除完整分数矩阵的显存落地。FA2 增加序列维并行、优化 warp 分工与非矩阵计算。FA3 在 Hopper 上使用 TMA 与 WGMMA，把搬运、矩阵乘和 softmax 重叠。FA4 针对 Blackwell 的矩阵与标量吞吐差距，利用 TMEM、流水调度、条件重标定和部分指数软件模拟。"
    },
    {
      "question": "FA4 为什么可以延迟更新行最大值？会影响 Softmax 正确性吗？",
      "answer": "Softmax 的分子和分母只要使用同一个平移基准，实数下比例就相同。新块最大值只比旧基准高一点时，继续用旧基准求指数并累积，能跳过整个历史输出向量的重标定。超过安全阈值时更新基准，并同时缩放分母与历史加权和。\n\n论文给出以 2 为底的阈值 8 示例，意味着允许最多约 256 倍的尺度变化。具体阈值要结合中间 dtype、溢出余量和实测误差，首个有效块及全 mask 行也要单独处理。"
    },
    {
      "question": "FA4 的近似 exp 怎么做？为什么只替换部分元素？",
      "answer": "把 exp 换成适当缩放后的 exp2，拆成整数和小数两部分。整数次幂用浮点指数位构造，小数部分用 Horner 形式的低阶多项式和 FMA 计算，让普通运算单元分担 MUFU.EX2 的压力。\n\n软件路径会增加指令和寄存器需求。论文按 tile 只模拟部分元素，其余仍用硬件指数。是否获益要看 MUFU 是否卡住关键路径、FMA 是否有余量，以及目标 dtype 下的误差和 spill。"
    },
    {
      "question": "怎么判断 B300 和 B200 的特殊函数吞吐差异？",
      "answer": "先确认实际芯片、SM 数和运行频率。对两卡编译相同语义的 exp2 微基准，检查 SASS 是否落到 MUFU.EX2。多条独立运算链配足够 warp 测吞吐，单条依赖链测延迟，防止常量折叠并保留输出。\n\n分别报告整卡每秒操作数和每 SM 每周期操作数。FA4 论文给出的 B200 基准为 16 次/SM/周期。B300 需按其指令实现和测量确定，再在真实 Attention 形状下检查是否减少了等待。"
    }
  ]
});

interviewRounds.push({
  "id": "momo-alimama-infra-1",
  "author": "momo（薄肌早睡中）",
  "role": "阿里妈妈 · AI Infra",
  "company": "阿里巴巴",
  "series": "momo-alimama",
  "title": "一面",
  "order": 1,
  "keywords": [
    "VAE 空间并行",
    "Online Softmax",
    "随机置换"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6aa3ff60000000002901aab6"
    },
    {
      "label": "DistVAE",
      "url": "https://github.com/xdit-project/DistVAE"
    },
    {
      "label": "Online Softmax 论文",
      "url": "https://arxiv.org/abs/1805.02867"
    },
    {
      "label": "CUDA 最佳实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "Dartmouth 随机置换与环长证明",
      "url": "https://math.dartmouth.edu/~pw/solutions.pdf#page=3"
    }
  ],
  "questions": [
    {
      "question": "VAE 怎么沿空间做并行？为什么需要 Halo Exchange？",
      "answer": "沿高或宽把 feature map 分片，每卡负责自己的输出区域。卷积核会跨越分片边界，因此要把相邻 rank 的边缘输入交换过来。以 stride=1、dilation=1 的 3×3 卷积为例，按高度切时内部边界各需要邻卡的一行。可先发起交换，计算内部区域，等数据到齐后再处理边界。"
    },
    {
      "question": "叠多层卷积和上下采样后，怎样保证拼接位置和数值一致？",
      "answer": "从目标输出范围逐层反推需要的输入范围，考虑 kernel、dilation、stride、padding 与上采样相位。交换足够的重叠区域后裁掉多算的 halo，只在整张图的真实外边界使用原来的 padding。若 GroupNorm 跨被切开的维度，需合并各卡的计数、和与平方和等统计量。用单卡结果逐层验证接缝、奇数尺寸和极小分片。"
    },
    {
      "question": "手撕代码 · CUDA Online Softmax 怎样在线更新并跨线程合并？",
      "answer": "每个线程分段读取，维护当前最大值 m 和对应的指数和 l。合并两组状态时，取较大最大值作为共同基准，将两边的指数和换到同一基准后相加。warp 内用 shuffle 合并，再让各 warp 通过 Shared Memory 做 CTA 归约。最后重读输入或使用保留值计算每个输出。",
      "example": {
        "text": "中间状态用 FP32。若一行跨多个 CTA，先写分块统计，再跨块归并，最后归一化。整行都被 mask 时按接口约定单独输出。",
        "code": {
          "caption": "合并两个有效分段的 CUDA 风格伪代码",
          "text": "merge(a, b):\n    if a.l == 0: return b\n    if b.l == 0: return a\n    m = max(a.m, b.m)\n    l = a.l * exp(a.m - m)\n    l += b.l * exp(b.m - m)\n    return (m, l)\n\nstate = (-inf, 0)\nfor j in my_valid_columns:\n    state = merge(state, (x[j], 1))\nm, l = block_reduce(state, merge)\nfor j in my_valid_columns:\n    y[j] = exp(x[j] - m) / l"
        }
      }
    },
    {
      "question": "100 张卡各找自己的任务包，最多查 50 次且不能通信，怎样提高全体成功概率？",
      "answer": "假设 100 个包的编号互异，等概率随机放在 100 个编号位置。卡 i 先查位置 i，读到编号 j 就去查位置 j，找到 i 即停。位置到包编号是一份随机置换，每张卡沿自己所在的环走。全部成功等价于最长环长度不超过 50。\n\n长度 k>50 的环最多只有一个。选 k 个编号有 C(100,k) 种，排成环有 (k−1)! 种，其余位置有 (100−k)! 种。除以 100!，出现该长度环的概率为 1/k。各种超长环事件互斥，所以全体成功概率是 1−Σₖ₌₅₁¹⁰⁰ 1/k≈31.18%。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-nio-infra-1",
  "author": "十月海",
  "company": "蔚来",
  "role": "智能座舱 · AI Infra",
  "series": "oct-nio",
  "order": 1,
  "title": "一面",
  "keywords": [
    "算子融合",
    "TTFT",
    "前缀缓存",
    "端侧推理"
  ],
  "sources": [
    {
      "label": "原帖 · 三轮合记",
      "url": "https://www.xiaohongshu.com/explore/6b155bfa0000000014020061"
    },
    {
      "label": "CUDA 访存与性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "vLLM 前缀缓存设计",
      "url": "https://docs.vllm.ai/en/latest/design/prefix_caching/"
    },
    {
      "label": "Nsight Compute 性能分析",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    },
    {
      "label": "PyTorch 批处理数值误差",
      "url": "https://docs.pytorch.org/docs/main/notes/numerical_accuracy.html"
    }
  ],
  "questions": [
    {
      "question": "融合两个算子为什么可能降低 TTFT？怎么估上限？",
      "answer": "融合可省一次中间张量写回和再读，还能减少 kernel 启动与同步。首 token 要经过排队、预处理、模型前向和采样。若被融合部分占原 TTFT 的 20%，即使这部分变快 2 倍，其他开销固定时，整体加速也只有 1/(0.8+0.2/2)≈1.11 倍。"
    },
    {
      "question": "融合后如何证明数值没有出问题？",
      "answer": "先按原算子的执行顺序建立 FP32 或高精度参考，固定权重和输入，覆盖尾块、极值、非连续布局和真实序列长度。比较最大绝对误差、相对误差与异常值，再按层追踪首个差异。归约顺序、累加精度变化可能造成舍入差异，最后还需验证任务质量和生成稳定性。"
    },
    {
      "question": "怎样设计缓存复用的性能对照实验？",
      "answer": "取相同长度、不同共享前缀比例的请求，分别跑关闭复用、开启但冷缓存、预热后命中三组。固定采样、到达顺序和并发，先排除首次编译，再统计实际复用 token 数、剩余 Prefill 耗时、P50/P95 TTFT 和总输出吞吐。预热模型和预热前缀分开操作，避免把冷启动算成缓存收益。"
    },
    {
      "question": "怎么确认命中后跳过了哪些工作，节省是否会随命中率线性变化？",
      "answer": "检查调度器本次实际计算的后缀长度，以及 GPU 侧 Q 行数和历史 KV 长度。命中的前缀省下重复前向，后缀仍要关注历史。页对齐、最后位置 logits 重算以及 CPU 开销也能影响结果，所以命中 token 占比不能直接当作延迟降幅。"
    },
    {
      "question": "智能座舱的短请求、小 batch，先优化什么？",
      "answer": "按端到端时间线拆音频或文本预处理、分词、CPU 调度、设备启动、模型前向和首包返回。短序列时固定开销可能占很大比例，可试常驻模型、预分配缓冲、稳定形状的图回放和少量关键融合。再比较量化与固定系统前缀复用，把首响应尾延迟、功耗和持续运行时的降频一起测。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-nio-infra-2",
  "author": "十月海",
  "company": "蔚来",
  "role": "智能座舱 · AI Infra",
  "series": "oct-nio",
  "order": 2,
  "title": "二面",
  "keywords": [
    "Ring Attention",
    "分块调度",
    "投机解码",
    "LCS"
  ],
  "sources": [
    {
      "label": "原帖 · 三轮合记",
      "url": "https://www.xiaohongshu.com/explore/6b155bfa0000000014020061"
    },
    {
      "label": "Ring Attention",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "SGLang 动态分块流水线",
      "url": "https://www.lmsys.org/blog/2026-01-15-chunked-pipeline/"
    },
    {
      "label": "vLLM 投机解码接受率指标",
      "url": "https://docs.vllm.ai/en/latest/features/speculative_decoding/acceptance_metrics/"
    },
    {
      "label": "vLLM KV Cache 规格与分组",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/kv_cache_interface.py"
    },
    {
      "label": "vLLM 前缀缓存设计",
      "url": "https://docs.vllm.ai/en/latest/design/prefix_caching/"
    }
  ],
  "questions": [
    {
      "question": "多轮对话里做 Ring Attention，每轮还要把全部输入重跑一遍吗？",
      "answer": "先查同一会话实际可复用的 token 前缀，只为新增后缀生成 Q 和新 KV。若历史 KV 按位置分片，本地 Q 可以边接收各块 KV 边更新在线 softmax 统计量。对话轮数与环上通信轮数是两个量。p 卡完整遍历通常处理 p 个块，其中一块在本地，还需 p−1 次邻卡传输。"
    },
    {
      "question": "长输入和短输入的 chunk 能用同一个配置吗？",
      "answer": "同一条请求已有 H 个历史位置，本轮新算 q 个位置，稠密因果 Attention 的有效配对数约为 qH+q(q+1)/2。长历史的相同 q 会更贵，可用分桶实测或预测时延调小后段。短请求若能一次算完，通常减少切块和额外排队更合算。"
    },
    {
      "question": "从开源社区引入新 feature，怎么把它落到自己的后端？",
      "answer": "先核对上游改动依赖的模型、设备、版本和并行布局，列出调度、元数据、算子和 KV 接口变化。准备一个最小正确性用例，再补多请求、跨页、图回放及组合特性的边界测试。保留可关闭的新路径，用固定基线和代表性流量验证性能后再逐步启用。"
    },
    {
      "question": "投机解码接受率很高，端到端加速比为什么仍可能很低？",
      "answer": "先区分接受草稿的比例和每轮实际产出。草稿很短时即使全接受，一轮也只多出少量 token。比较起草、验证、采样和调度的总墙钟时间除以实际输出数。短回答或长 Prefill 会进一步稀释 Decode 收益，大 batch 时验证还会额外占用计算容量。"
    },
    {
      "question": "KV 管理模块向调度器、模型和 Attention kernel 分别提供什么？",
      "answer": "模型层声明每层缓存规格和分组。调度器请求分配、查前缀、持有或释放引用，管理抢占与回收。运行时把逻辑块表、slot mapping、真实长度和缓存张量交给后端。接入新布局时验证写入位置、跨页读回、复用一致性和结束后的引用计数。"
    },
    {
      "question": "手撕最长公共子序列，怎样写状态转移并压到一行空间？",
      "answer": "dp[i][j] 表示两个前缀的最长公共子序列长度。末字符相同就取左上角加一，否则取上方和左方的最大值。可跳过字符，所以无需连续。时间 O(mn)，只求长度时把较短的字符串放到列维，空间 O(min(m,n))。",
      "example": {
        "text": "从左到右覆盖当前行时，diag 暂存上一行的左上角，up 暂存即将被覆盖的上一行同列值。",
        "code": {
          "caption": "Python · 最长公共子序列长度",
          "text": "def lcs(a, b):\n    if len(a) < len(b):\n        a, b = b, a\n    dp = [0] * (len(b) + 1)\n    for x in a:\n        diag = 0\n        for j, y in enumerate(b, 1):\n            up = dp[j]\n            if x == y:\n                dp[j] = diag + 1\n            else:\n                dp[j] = max(up, dp[j - 1])\n            diag = up\n    return dp[-1]"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "oct-nio-infra-3",
  "author": "十月海",
  "company": "蔚来",
  "role": "智能座舱 · AI Infra",
  "series": "oct-nio",
  "order": 3,
  "title": "三面",
  "keywords": [
    "上下文并行",
    "KV 交错存储",
    "Pipeline Bubble",
    "在线调度"
  ],
  "sources": [
    {
      "label": "原帖 · 三轮合记",
      "url": "https://www.xiaohongshu.com/explore/6b155bfa0000000014020061"
    },
    {
      "label": "Ring Attention",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "vLLM Ascend 上下文并行",
      "url": "https://docs.vllm.ai/projects/ascend/en/main/developer_guide/Design_Documents/context_parallel.html"
    },
    {
      "label": "vLLM 分区 Attention 结果合并",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/attention/ops/dcp.py"
    },
    {
      "label": "vLLM 前缀缓存设计",
      "url": "https://docs.vllm.ai/en/latest/design/prefix_caching/"
    },
    {
      "label": "vLLM KV Cache 规格与分组",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/kv_cache_interface.py"
    },
    {
      "label": "vLLM 调度优化文档",
      "url": "https://docs.vllm.ai/en/latest/configuration/optimization/"
    }
  ],
  "questions": [
    {
      "question": "长序列的 CP、All-Gather 和 Ring Attention 分别解决哪一层问题？",
      "answer": "CP 决定怎样把一条长序列拆给多卡。若各 rank 保留本地 Q，All-Gather 可以先收齐所需 KV 再计算。Ring 则逐块收发 KV，收到一块就计算并更新局部归一化结果。全环遍历的总字节量可能与环形 Gather 相近，主要收益来自降低临时显存和隐藏通信。"
    },
    {
      "question": "看到流水线空闲，怎样区分启动排空、负载不均和通信等待？",
      "answer": "按 stage 标出每个微批的就绪、收发和计算时间。空闲集中在首尾通常是填充排空，中间阶段持续等待同一慢段则查分层或分块。若发送已发起但接收端长期等事件，继续查链路和依赖。比较优化前后必须固定窗口与微批数，同时报告空闲占比及总时延。"
    },
    {
      "question": "DCP 按位置交错存 KV，Prefix Cache 又按整块命中，两者冲突吗？",
      "answer": "前缀匹配按逻辑 token 顺序判断，交错描述的是位置落在哪个 rank。若每 g 个 token 换卡，位置 t 的拥有者可写为 ⌊t/g⌋ mod p。用全局块到各 rank 局部页的映射恢复历史。复用前要确认所需分片都有效，并向下对齐到框架可复用的边界。"
    },
    {
      "question": "两卡交错存储、每卡一页 4 个位置，10 个相同前缀 token 能复用几个？",
      "answer": "若两卡逐 token 交错，各卡物理页能装 4 个位置，则一组对应的物理页合计覆盖全局位置 0～7。卡 0 保存 0、2、4、6，卡 1 保存 1、3、5、7。假设后端按这种完整页组复用，10 个相同前缀 token 可先命中 8 个，剩余两位再计算。"
    },
    {
      "question": "把 KV Cache 移到另一种硬件，需要重做哪些适配？",
      "answer": "保留逻辑块生命周期、位置和引用语义，重新核对物理页布局、stride、对齐、dtype、向量宽度和 kernel 接口。用带位置标记的数据往返验证，覆盖跨页、尾块、不同头数及多卡分片。性能上再看连续访问、重排成本和带宽利用率。"
    },
    {
      "question": "Continuous Batching 的调度单位是什么？在线与离线怎样取舍？",
      "answer": "以一次模型迭代为单位更新可执行请求。完成的请求退出，等待队列中的新请求在 KV 和 token 预算允许时加入。在线重视首响应、输出间隔和公平性，需要控制长 Prefill 占用。离线可按长度分桶、增加 batch 并重排任务，重点优化总完成时间和有效吞吐。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-didi-infra-1",
  "author": "十月海",
  "company": "滴滴",
  "role": "自动驾驶 · AI Infra",
  "series": "oct-didi",
  "order": 1,
  "title": "一面",
  "keywords": [
    "长上下文",
    "KV Cache",
    "ZeRO",
    "CUDA 手写"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合记",
      "url": "https://www.xiaohongshu.com/explore/6aaac5da000000002b01d3f0"
    },
    {
      "label": "Ring Attention",
      "url": "https://arxiv.org/abs/2310.01889"
    },
    {
      "label": "vLLM KV Cache 规格与分组",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/kv_cache_interface.py"
    },
    {
      "label": "vLLM MLA 两种计算路径",
      "url": "https://docs.vllm.ai/en/latest/api/vllm/model_executor/layers/attention/mla_attention/"
    },
    {
      "label": "vLLM-Ascend SFA 的索引与 KV 分片",
      "url": "https://docs.vllm.ai/projects/ascend/en/v0.23.0/developer_guide/Design_Documents/context_parallel.html"
    },
    {
      "label": "Qwen3.5 混合注意力说明",
      "url": "https://huggingface.co/docs/transformers/main/en/model_doc/qwen3_5"
    },
    {
      "label": "DeepSpeed ZeRO 论文",
      "url": "https://arxiv.org/abs/1910.02054"
    },
    {
      "label": "DeepSpeed ZeRO 分片策略",
      "url": "https://www.deepspeed.ai/tutorials/zero/"
    },
    {
      "label": "AdamW 公式",
      "url": "https://docs.pytorch.org/docs/main/generated/torch.optim.adamw.AdamW_class.html"
    },
    {
      "label": "RMSNorm 论文",
      "url": "https://arxiv.org/abs/1910.07467"
    },
    {
      "label": "Online Normalizer 论文",
      "url": "https://arxiv.org/abs/1805.02867"
    },
    {
      "label": "Triton 融合 Softmax",
      "url": "https://triton-lang.org/main/getting-started/tutorials/02-fused-softmax.html"
    },
    {
      "label": "GLU 变体论文",
      "url": "https://arxiv.org/abs/2002.05202"
    }
  ],
  "questions": [
    {
      "question": "长序列 Attention 的聚合等待从哪里来？如何把它和计算重叠？",
      "answer": "若先 All-Gather 再启动整段 Attention，本地已有 KV 也得等最慢一块到达。可保留本地 Q，先计算本地块，用通信流搬运下一块，并用双缓冲和事件保证读写顺序。局部 Attention 输出用各块的 softmax 分母加权合并。小块的启动和同步过多时，重叠收益会下降。"
    },
    {
      "question": "KV 管理如何适配不同注意力结构？",
      "answer": "模型描述逻辑缓存对象，管理器按每层页大小、dtype、布局和生命周期分组。普通注意力有分头 K/V，MLA 可存压缩向量及位置分量，稀疏路径还可能有索引缓存，线性层可存递推状态。每种后端分别验证物理读写与前缀恢复，避免让调度器依赖具体内存排列。"
    },
    {
      "question": "MLA、SFA 和线性 Attention 的计算及缓存有何区别？",
      "answer": "MLA 用共享潜向量压缩每个历史位置的 KV。按 Sparse Flash Attention 理解 SFA 时，索引器筛出候选位置，再做稀疏注意力，减少访问的历史位置数，但仍可能要保存全历史 KV 和索引。递推型线性 Attention 将历史更新到固定大小的状态，若模型混有全注意力层，那些层的 KV 仍会随长度增长。"
    },
    {
      "question": "GQA 缓存怎么估？从逻辑大小到单卡实际用量还要算什么？",
      "answer": "单条序列每层约为 2×长度×KV 头数×head_dim×元素字节数。例如 32768 token、8 个 KV 头、维度 128、BF16，每层是 128 MiB，32 层是 4 GiB。单卡要按本地层数、KV 头分片或复制、序列分片调整，并计入页尾浪费、scale 和并发。"
    },
    {
      "question": "长序列在 Pipeline 中怎样切分和调度？",
      "answer": "每个 stage 负责连续层和本地 KV，相邻 stage 传中间激活。把长输入分成可逐步推进的块，按历史长度和 stage 预测时间平衡工作量，独立请求可以交错填槽。下一块必须能看到上一块已写好的前缀，跨 stage 还要一致维护请求 ID、偏移和完成状态。"
    },
    {
      "question": "ZeRO-2 和 ZeRO-3 的模型状态显存怎样拆？",
      "answer": "假设 P 个参数、数据并行度 D，权重和梯度各 2 字节，FP32 主权重及 Adam 两个矩各 4 字节。未分片共 16P 字节。ZeRO-2 保留完整低精度参数，梯度和优化器状态分片，约 2P+14P/D。ZeRO-3 连参数也分片，静态约 16P/D。峰值还需加激活、收集参数的临时区和通信桶。"
    },
    {
      "question": "ZeRO-2 和 ZeRO-3 每步分别多大通信量？",
      "answer": "以相同位宽、完整参数或梯度都是 S 字节、Ring 单卡单向发送计。ZeRO-2 常见一次梯度 Reduce-Scatter 加一次更新后参数 All-Gather，约 2(D−1)S/D。ZeRO-3 若前向后立即释放完整参数，反向前要再 All-Gather，理想化约 3(D−1)S/D。驻留策略、梯度累积、重计算与通信精度会改变实际流量。"
    },
    {
      "question": "AdamW 为什么要把权重衰减和自适应梯度更新分开？",
      "answer": "先用梯度更新一阶矩和二阶矩并做偏差修正，再按自适应步长更新参数。AdamW 额外将参数乘以 1−学习率×衰减系数。这样衰减项不进入梯度矩估计，避免同样的正则项被各参数不同的自适应分母缩放。"
    },
    {
      "question": "手撕 CUDA RMSNorm，一行数据怎样分工？",
      "answer": "一行交给一个 Block，各线程跨步读列，用 FP32 累加平方和。先 Warp 内归约，再把每个 Warp 的部分和放到共享内存，跨 Warp 合并并广播逆均方根。每个线程输出 xⱼ·γⱼ·rsqrt(Σx²/N+ε)。",
      "example": {
        "text": "以下为 CUDA 风格伪代码，block_sum 包含跨 Warp 同步并向全块返回同一结果。尾线程即使没有有效列也要参与归约。",
        "code": {
          "caption": "每块一行，按列跨步",
          "text": "row = blockIdx.x\ncols = range(threadIdx.x, N, blockDim.x)\nss = 0.0\nfor j in cols:\n    x = float(X[row, j])\n    ss += x * x\ninv = rsqrt(block_sum(ss) / N + eps)\nfor j in cols:\n    Y[row, j] = X[row, j] * inv * gamma[j]"
        }
      }
    },
    {
      "question": "手写稳定 Softmax，为什么要减行最大值？",
      "answer": "同一行所有分数减去相同常数不会改变归一化结果。减行最大值后有效指数最大为 1，可避免上溢。每块管一行，线程先求局部最大值，块内归约后求指数和，再做除法。对填充位只贡献 0，整行都无效时单独处理。",
      "example": {
        "text": "假设有效输入有限，block_max 和 block_sum 均在整个块内归约并广播。",
        "code": {
          "caption": "行 Softmax 伪代码",
          "text": "cols = range(threadIdx.x, N, blockDim.x)\nm = block_max(max((X[row,j] for j in cols), default=-inf))\nz = block_sum(sum(exp(X[row,j] - m) for j in cols))\nfor j in cols:\n    Y[row,j] = exp(X[row,j] - m) / z"
        }
      }
    },
    {
      "question": "Online Softmax 跨 tile 怎样更新最大值与分母？",
      "answer": "对每个非空块保存局部最大值 b 和相对它的指数和 t。历史最大值由 m 变成 m′ 时，旧分母必须乘 exp(m−m′) 才能与新块相加。输出普通 Softmax 仍要保留或重读输入，Attention 则可同步更新对 V 的加权和。",
      "example": {
        "text": "忽略全掩码块，若整行为空则另定义输出，防止 −∞ 减 −∞。",
        "code": {
          "caption": "分块归并",
          "text": "m, z = -inf, 0\nfor block in nonempty_blocks:\n    b = max(block)\n    t = sum(exp(x - b) for x in block)\n    new_m = max(m, b)\n    z = z * exp(m - new_m) + t * exp(b - new_m)\n    m = new_m"
        }
      }
    },
    {
      "question": "SwiGLU 的 CUDA 实现要注意什么？",
      "answer": "若输入最后一维是 [gate, up] 拼接的 2D 个元素，输出最后一维是 D。每个输出位置取对应两个分量，计算 gate·sigmoid(gate)·up。它是逐元素操作，正常无需跨线程归约。确认两段的顺序和 stride，尾部按边界保护。",
      "example": {
        "text": "下面假设输入按行连续存放，行数为 rows，D 表示每个分支的宽度。",
        "code": {
          "caption": "SwiGLU 索引伪代码",
          "text": "i = blockIdx.x * blockDim.x + threadIdx.x\nif i < rows * D:\n    row, col = divmod(i, D)\n    off = row * (2 * D) + col\n    g = float(X[off])\n    Y[i] = (g * sigmoid(g)) * float(X[off + D])"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "oct-didi-infra-2",
  "author": "十月海",
  "company": "滴滴",
  "role": "自动驾驶 · AI Infra",
  "series": "oct-didi",
  "order": 2,
  "title": "二面",
  "keywords": [
    "动态调度",
    "DCP + MTP",
    "torch.compile",
    "Triton"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合记",
      "url": "https://www.xiaohongshu.com/explore/6aaac5da000000002b01d3f0"
    },
    {
      "label": "SGLang 动态分块流水线",
      "url": "https://www.lmsys.org/blog/2026-01-15-chunked-pipeline/"
    },
    {
      "label": "多 token 验证的 DCP 边界讨论",
      "url": "https://github.com/vllm-project/vllm/issues/50391"
    },
    {
      "label": "vLLM 分区 Attention 结果合并",
      "url": "https://github.com/vllm-project/vllm/blob/main/vllm/v1/attention/ops/dcp.py"
    },
    {
      "label": "PyTorch 算子分发",
      "url": "https://docs.pytorch.org/tutorials/advanced/dispatcher.html"
    },
    {
      "label": "PyTorch 编译机制",
      "url": "https://docs.pytorch.org/docs/stable/torch.compiler.html"
    },
    {
      "label": "Dynamo 的图捕获与守卫",
      "url": "https://docs.pytorch.org/docs/stable/user_guide/torch_compiler/compile/programming_model.dynamo_core_concepts.html"
    },
    {
      "label": "Nano-vLLM 调度源码",
      "url": "https://github.com/GeeeekExplorer/nano-vllm/blob/main/nanovllm/engine/scheduler.py"
    },
    {
      "label": "Triton 官方调试指南",
      "url": "https://triton-lang.org/main/programming-guide/chapter-3/debugging.html"
    }
  ],
  "questions": [
    {
      "question": "可变长度请求怎样建模和调度，为什么只看 token 总数不够？",
      "answer": "用每条请求的新增长度 q、已缓存历史 H 估稠密因果可见配对数 qH+q(q+1)/2，再按批内各请求求和。把 GEMM、Attention、KV 读写和通信分别按真实设备 profile 校准。按预测时延分配本步预算，限制长请求独占，并用等待时间避免短请求或长请求长期饥饿。"
    },
    {
      "question": "DCP 叠加 MTP 时，为什么把多行 Query 摊平后还要维护边界？",
      "answer": "扁平数组相邻的两行可能属于不同请求。要用请求起点、有效长度和全局位置还原每一行的因果范围。对历史 H 和本轮第 j 个查询，链式验证只允许看到同一请求位置不超过 H+j 的 KV。再依照位置到 rank 的映射换算成本地可见长度，归并局部输出时保留每行的 LSE。"
    },
    {
      "question": "直接让草稿长度能被 DCP 度数整除，可以省掉不同的 Mask 吗？",
      "answer": "即使验证总长度恰好整除，每一行能看到的新增 token 数仍按 1、2、3 依次增加，历史尾部也可能错位。比如两卡交错、历史 8 个位置、验证两位，第一行两卡分别可见 5 和 4 个，第二行才是 5 和 5。Padding 可以统一张量形状，仍需按真实位置屏蔽未来和无效项。"
    },
    {
      "question": "PyTorch 里调用一个算子，怎么选到 CPU 或 CUDA 的实现？",
      "answer": "算子有 schema 和按 Dispatch Key 注册的实现。调用时由张量的设备、布局和线程局部模式等合成 key set，按优先级分发。Autograd 或 Autocast 等包装层可以先做记录或类型转换，再 redispatch 到具体后端。遇到错误要区分缺少设备 kernel、缺少梯度规则，以及输入布局不支持。"
    },
    {
      "question": "torch.compile 中 Dynamo、FX、AOTAutograd、Inductor 和 CUDA Graph 分别干什么？",
      "answer": "Dynamo 从 Python 执行中提取可编译区域，生成 FX 图并加运行条件检查。AOTAutograd 可在训练时构造前向和反向图，Inductor 做分解、融合、调度和代码生成，例如 GPU 上生成 Triton kernel。CUDA Graph 是可选的设备执行回放机制，用于降低重复提交开销。"
    },
    {
      "question": "动态图为什么会反复编译或出现 graph break？",
      "answer": "遇到不支持的 Python 行为或数据依赖控制流，Dynamo 可能中断捕获并回到 Python。输入形状、stride 或对象状态改变使原有 guard 失效时，可能触发重新编译。用 graph_breaks、recompiles 日志找原因，再决定动态形状、分桶、移出副作用或自定义算子边界。"
    },
    {
      "question": "C++ 的栈与堆有什么区别？",
      "answer": "自动存储期的局部对象通常随作用域退出而析构。动态分配的对象可跨越当前调用生存，应通过 RAII 或智能指针管理释放。局部 vector 的控制对象和它分配的元素缓冲区可能在不同位置。大局部数组和深递归容易耗尽线程栈，返回失效局部对象的引用会产生悬空引用。"
    },
    {
      "question": "手撕 LRU，如何让 get 和 put 的平均复杂度都是 O(1)？",
      "answer": "哈希表把 key 定位到双向链表节点，链表头放最近使用项，尾部放最久未使用项。读命中和覆盖写都把节点移到头部，新增超容量就同时从链表和哈希表删除尾节点。需要覆盖空容量、已有键更新、单节点移除和未命中。",
      "example": {
        "text": "使用哨兵节点简化摘链和头插。unlink 与 push_front 都只修改常数个指针。",
        "code": {
          "caption": "哈希表与链表同步更新",
          "text": "def get(key):\n    if key not in index: return -1\n    node = index[key]\n    unlink(node)\n    push_front(node)\n    return node.value\n\ndef put(key, value):\n    if capacity == 0: return\n    if key in index:\n        node = index[key]\n        unlink(node)\n        node.value = value\n    else:\n        node = Node(key, value)\n        index[key] = node\n    push_front(node)\n    if len(index) > capacity:\n        victim = tail.prev\n        unlink(victim)\n        del index[victim.key]"
        }
      }
    },
    {
      "question": "Nano-vLLM 如何做分块 Prefill，怎样影响 TTFT 和吞吐？",
      "answer": "以所附 scheduler.py 的实现为例，先扫描等待队列，按剩余 token 预算安排 Prefill。放不下的首条可切块推进，未完成输入时只更新已计算长度，最后一块完成后才保留采样结果。该调度器选到 Prefill 会先返回这一批。chunk 较小能限制单次计算，但增加轮数与启动成本，实际还要看是否给 Decode 留了调度机会。"
    },
    {
      "question": "Triton kernel 的结果不对或编译失败，应该怎样调试？",
      "answer": "先缩到能触发问题的最小 shape，与高精度参考逐项比较，重点测奇数维、stride、越界 mask 和归约 dtype。编译问题用 static_assert 检查块大小与编译期参数，运行问题可用解释器、device_assert 和内存检查工具。再对照生成 IR、寄存器与访存 profile，逐步恢复 autotune 和并行优化。"
    }
  ]
});

interviewRounds.push({
  "id": "oct-kuaishou-risk-infra-1",
  "author": "十月海",
  "company": "快手",
  "role": "AI Infra（风控）",
  "series": "oct-kuaishou-risk",
  "order": 1,
  "title": "一面",
  "keywords": [
    "低延迟",
    "Roofline",
    "AWQ",
    "手撕三数之和"
  ],
  "sources": [
    {
      "label": "原帖 · 一面",
      "url": "https://www.xiaohongshu.com/explore/6a8d97d3000000002c03c045"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    },
    {
      "label": "Nsight Compute 性能分析",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    },
    {
      "label": "CUDA 访存与性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "Qwen3.5 混合注意力说明",
      "url": "https://huggingface.co/docs/transformers/main/en/model_doc/qwen3_5"
    },
    {
      "label": "AWQ 论文",
      "url": "https://arxiv.org/abs/2306.00978"
    },
    {
      "label": "vLLM 量化支持",
      "url": "https://docs.vllm.ai/en/latest/features/quantization/"
    },
    {
      "label": "vLLM 调度优化文档",
      "url": "https://docs.vllm.ai/en/latest/configuration/optimization/"
    }
  ],
  "questions": [
    {
      "question": "风控小模型追求低延迟，先优化哪些开销？",
      "answer": "把请求拆成网络、特征获取、排队、输入整理、设备传输、前向和返回。小模型的计算短，固定开销和尾部抖动常更明显。先看热点特征复用、常驻模型、内存池、轻量批处理和图回放。比较单请求与目标 QPS 下的 P99，避免为了凑批让请求等太久。"
    },
    {
      "question": "写矩阵 kernel 时，如何把工作分给 Block、Warp 和线程？",
      "answer": "先把输出 M×N 平铺成 Block Tile，各 Block 负责独立输出区域。沿 K 循环搬入 A/B 子块，Warp 进一步分配输出片段，线程持有寄存器级数据。优先让连续 lane 访问连续地址。小 M 场景若输出块太少，可试更小 Tile 或 Split-K，并测额外归约是否值得。"
    },
    {
      "question": "GPU 的 SM、Warp 和内存层级怎样影响性能？",
      "answer": "SM 调度就绪 Warp，寄存器和共享内存会限制同一 SM 上能驻留的 Block 数。寄存器存局部累加，共享内存让 Block 复用 tile，L2 和 HBM 承担更大范围访问。先用时间线找热点，再量实际带宽、活跃 Warp、指令吞吐与等待原因。高 occupancy 只表示有更多隐藏等待的机会。"
    },
    {
      "question": "Roofline 怎么用？哪种情况下提算力几乎无效？",
      "answer": "算术强度 I 是实际工作量 FLOPs 除以目标存储层搬运的字节数，吞吐上界约为 min(对应精度的峰值算力, 带宽×I)。例如有效带宽 2 TB/s、强度 10 FLOP/Byte，带宽上限约 20 TFLOP/s。实际已接近这条线时，优先减少读写或提高复用。远低于两条上界则再查调度、分支和同步。"
    },
    {
      "question": "不同长度请求混批，怎么兼顾吞吐和风控尾延迟？",
      "answer": "对 shape 接近的请求做分桶，设置每批工作量和最长等待时间上限。长任务可切成较小单元，与短任务争用时按截止时间或优先级安排。用独立的输入长度分布和突发流量比较同一 P99 下的吞吐，并观察 padding 比例和极端等待。"
    },
    {
      "question": "线性 Attention 为什么能节省历史读取？短序列上一定更快吗？",
      "answer": "一类线性注意力把历史累积成可递推更新的状态，每步只读写状态，避免扫描全部历史 KV。实际状态可能是较大的矩阵，还可能附带卷积状态。短序列时，固定成本会抵消省下的历史读取。混合模型还要单独算完整注意力层的开销。"
    },
    {
      "question": "AWQ 和 W8A16 的 forward 分别怎么走？",
      "answer": "AWQ 是激活感知的权重量化方法，常见部署采用 W4A16。校准时按重要输入通道选等价缩放，再把权重按组量化、打包。推理时读取压缩权重及 scale，在 kernel 内解包和反量化后与高精度激活乘加。W8A16 只规定权重 8 位、激活 16 位，实际计算路径还取决于权重格式和后端。"
    },
    {
      "question": "手撕三数之和，怎么避免重复答案？",
      "answer": "排序后固定第一个数，用左右指针寻找剩余两数。总和小于零就右移左指针，大于零就左移右指针。命中后跳过两端的重复值，外层也跳过相同起点。时间 O(n²)，额外工作空间取决于排序实现。",
      "example": {
        "text": "以下以目标和为 0、返回不重复数值三元组为例。",
        "code": {
          "caption": "Python · 三数之和",
          "text": "def three_sum(nums):\n    a = sorted(nums)\n    out = []\n    for i in range(len(a) - 2):\n        if i > 0 and a[i] == a[i - 1]: continue\n        l, r = i + 1, len(a) - 1\n        while l < r:\n            total = a[i] + a[l] + a[r]\n            if total < 0:\n                l += 1\n            elif total > 0:\n                r -= 1\n            else:\n                x, y = a[l], a[r]\n                out.append([a[i], x, y])\n                while l < r and a[l] == x: l += 1\n                while l < r and a[r] == y: r -= 1\n    return out"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "oct-kuaishou-risk-infra-2",
  "author": "十月海",
  "company": "快手",
  "role": "AI Infra（风控）",
  "series": "oct-kuaishou-risk",
  "order": 2,
  "title": "二面",
  "keywords": [
    "分布式系统",
    "数值一致性",
    "高并发",
    "链表"
  ],
  "sources": [
    {
      "label": "原帖 · 二面",
      "url": "https://www.xiaohongshu.com/explore/6a97951a000000000b0359bb"
    },
    {
      "label": "Megatron 并行策略",
      "url": "https://docs.nvidia.com/nemo/megatron-bridge/latest/parallelisms.html"
    },
    {
      "label": "Megatron 交错流水线",
      "url": "https://arxiv.org/abs/2104.04473"
    },
    {
      "label": "vLLM 数据并行",
      "url": "https://docs.vllm.ai/en/latest/serving/data_parallel_deployment/"
    },
    {
      "label": "PyTorch 批处理数值误差",
      "url": "https://docs.pytorch.org/docs/main/notes/numerical_accuracy.html"
    },
    {
      "label": "vLLM 投机解码接受率指标",
      "url": "https://docs.vllm.ai/en/latest/features/speculative_decoding/acceptance_metrics/"
    }
  ],
  "questions": [
    {
      "question": "训练和推理为什么都用数据并行，通信方式却不同？",
      "answer": "常规训练 DDP 让各副本读不同样本，反向时同步梯度，使更新后的权重一致。推理 DP 的副本处理不同请求，权重固定，普通稠密副本通常独立调度。若叠加 TP、PP 或 EP，仍会有相应的激活、流水线或专家通信。训练重点还有优化器与激活，推理还要管理 KV 和排队。"
    },
    {
      "question": "PP 在推理里的主要短板是什么？",
      "answer": "一个 token 依次通过所有 stage，末端采样结果返回后同一请求才能推进下一步。并发低时难以填满流水线，分层不均、长短请求混跑和跨段通信都会造成等待。可按真实 stage 耗时调整分层，分块处理长输入并穿插独立请求。多级流水带来的吞吐收益要与尾延迟同时评估。"
    },
    {
      "question": "离线吞吐优化和线上时延优化怎么做不同取舍？",
      "answer": "离线可重排任务、按长度分桶、拉大批次，并尽量让计算资源持续工作，主要看总完成时间和每卡有效吞吐。在线请求要约束排队、首响应、输出间隔和尾部延迟。比较时固定相同模型质量和流量，画出负载提高时延迟与吞吐的变化。"
    },
    {
      "question": "让 Agent 做性能优化，怎样防止它把实验做偏？",
      "answer": "先锁定基线、准确率下限、必须覆盖的形状与计时边界，再让 Agent 生成候选并运行可重复的基准。保留每轮版本、参数和原始数据，排查漏同步、只测最佳样本或牺牲精度。最后在隐藏 shape 与真实流量上用独立脚本复测。"
    },
    {
      "question": "同一请求单跑和混批时，为什么 Attention 输出会不同？",
      "answer": "批组成改变可能触发不同 tile、归约顺序和 kernel，浮点加法不满足结合律，末位差异可能改变贪心边界或采样。另有真正的实现错误，例如 跨请求的 mask 隔离失效、页映射错位、padding 泄露或位置编码偏移。先固定输入 token 和有效长度、关闭随机采样，在同一批反复运行，再只换同批邻居，逐层定位差异。"
    },
    {
      "question": "怎样区分数值误差、随机采样和真正的不确定性？",
      "answer": "先在完全相同的输入、布局和执行配置下重复比较 logits。若同配置也漂移，查随机数状态、并发写和原子规约。若只有换 batch 才变化，记录所选 kernel、shape 与首次误差放大的层。再和高精度参考比较误差分布、Top-k 边界与业务指标，避免只看最终文本是否逐字一致。"
    },
    {
      "question": "设计一个类似 12306 的高并发购票系统，怎样抗热点又不超卖？",
      "answer": "查询和写入分开。热门余票查询用缓存和请求合并，购票入口限流排队，按车次、日期等维度划分库存服务。座位按行程占用的区间记录，必须原子校验并锁定所需区间。订单带唯一幂等键，支付确认与超时释放依靠带版本的状态转换，消息重试与定期对账处理异常。缓存只能作为查询提示，实际库存以提交成功的锁定为准。"
    },
    {
      "question": "手撕链表两数相加，怎样处理长度不同和最终进位？",
      "answer": "按低位在前的常见约定，用两个指针加 carry，缺失位当 0。每步写入个位、保留进位。两个链表都结束后仍要检查 carry。时间 O(max(m,n))，除输出外额外空间 O(1)。若高位在前，可用两个栈从低位开始计算。",
      "example": {
        "text": "假设 ListNode(digit) 创建值为 digit 的链表节点。",
        "code": {
          "caption": "Python · 低位在前",
          "text": "def add_lists(a, b):\n    dummy = tail = ListNode(0)\n    carry = 0\n    while a or b or carry:\n        total = carry\n        if a:\n            total += a.val\n            a = a.next\n        if b:\n            total += b.val\n            b = b.next\n        carry, digit = divmod(total, 10)\n        tail.next = ListNode(digit)\n        tail = tail.next\n    return dummy.next"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "feng-pony-infra-1",
  "company": "小马智行",
  "author": "小冯别放弃",
  "role": "AI Infra",
  "series": "feng-pony-infra",
  "title": "一面",
  "order": 1,
  "keywords": [
    "FA3 反向",
    "CUDA 调度",
    "Nsight",
    "LayerNorm"
  ],
  "sources": [
    {
      "label": "原帖 · 小马智行一面",
      "url": "https://www.xiaohongshu.com/explore/6b1ebc61000000000202fa91"
    },
    {
      "label": "FA3 反向的 dQ 累加逻辑",
      "url": "https://github.com/Dao-AILab/flash-attention/blob/main/hopper/mainloop_bwd_sm90_tma_gmma_ws.hpp#L550-L613"
    },
    {
      "label": "CUTLASS Barrier 实现",
      "url": "https://github.com/NVIDIA/cutlass/blob/main/include/cutlass/barrier.h"
    },
    {
      "label": "CUDA 动态并行",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/04-special-topics/dynamic-parallelism.html"
    },
    {
      "label": "Nsight Compute 指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    },
    {
      "label": "Nsight Systems 指南",
      "url": "https://docs.nvidia.com/nsight-systems/UserGuide/"
    },
    {
      "label": "NVCC 编译流程",
      "url": "https://docs.nvidia.com/cuda/cuda-compiler-driver-nvcc/index.html"
    },
    {
      "label": "NVIDIA Warp 原语",
      "url": "https://developer.nvidia.com/blog/using-cuda-warp-level-primitives/"
    },
    {
      "label": "PyTorch LayerNorm",
      "url": "https://docs.pytorch.org/docs/main/generated/torch.nn.LayerNorm.html"
    }
  ],
  "questions": [
    {
      "question": "FlashAttention-3 反向为什么要给 dQ 归约排顺序？",
      "answer": "沿 KV 块分工时，每个 CTA 负责一段 K/V，多个 CTA 会为同一个 Q 块贡献 dQ 部分和。浮点加法受舍入顺序影响，普通原子累加能防止丢更新，但各 CTA 先后到达的顺序可能变化。\\n\\n确定性路径为同一输出块规定固定的累加次序，或让各 CTA 写到互不重叠的临时区，再用固定归约树合并。前者要等前驱，后者要额外的显存和读写。"
    },
    {
      "question": "dQ 的进度标记放在哪里，谁读取并推进它？",
      "answer": "以 FA3 的 SM90 参考实现为例，按 Q 块、batch 和 head 索引全局显存中的 dq_semaphore，反向预处理负责初始化。负责写回 dQ 的 Warp 调用 wait_eq，由指定线程检查计数值，Warp 内同步后才进入这个块的写回阶段。\\n\\n计算侧用共享内存交付部分和，写回侧选一个 lane 发起 TMA reduce-add。代码按异步操作和屏障协议等待并推进 arrive_inc，让下一份贡献可以进入。普通 block 内的 __syncthreads() 只覆盖本 CTA。"
    },
    {
      "question": "不同 Block 在哪张 SM 上运行、先后顺序由谁决定？自旋等待为什么可能死锁？",
      "answer": "设备按可用的寄存器、共享内存和驻留槽位调度 CTA。普通 grid 的 blockIdx 描述逻辑任务，执行次序没有保证。若后继 CTA 先驻留并一直占着资源等前驱，前驱可能根本进不了 SM。\\n\\n稳妥的方案是用两次 kernel 形成全局阶段边界，或让持久化 CTA 只取依赖已满足的工作。若用跨 CTA 计数器，还要保证前驱能被调度、数据发布顺序正确、空块也能推进协议。"
    },
    {
      "question": "CUDA 动态并行能解决跨 Block 的调度依赖吗？",
      "answer": "动态并行允许设备端线程发起子 grid，适合工作量由上一层计算结果决定的情况。它增加子任务启动和资源管理成本，也不会自动给同一 grid 的普通 CTA 排出执行顺序。已知阶段依赖通常直接用 stream 顺序、event 或 CUDA Graph 的依赖边表达更清楚。"
    },
    {
      "question": "Nsight Systems 和 Nsight Compute 怎么配合定位 Kernel 之间的空隙？",
      "answer": "先用 Systems 对齐 CPU 提交、CUDA API、各 stream、拷贝和 NCCL 时间线。GPU 空闲且 CPU 迟迟没提交，查数据准备、调度和同步 API。若指令已经提交，就查跨流 event、通信和对前驱的等待。还要确认其他 stream 是否正在工作。\\n\\n再用 Compute 分析占关键路径的 kernel，查看访存吞吐、Tensor Core 使用率、寄存器和共享内存、活跃 Warp 与停顿原因。分别测正常执行和带分析器执行的形态，防止把采样或重放开销算进收益。"
    },
    {
      "question": "Roofline 怎么判断一个算子受算力还是带宽限制？",
      "answer": "算术强度 I=浮点运算次数÷指定存储层的实际搬运字节数。性能上界约为 min(对应精度的峰值算力，I×持续带宽)。转折点在峰值算力除以持续带宽处。\\n\\n接近带宽斜线时优先减少读写和提升复用，接近算力平台时查矩阵指令、数据类型和 Tile 利用率。远低于两条上界时，要再查并行度、依赖链、分支和访存合并。"
    },
    {
      "question": "NVCC 如何把 CUDA C++ 变成 GPU 真正执行的指令？",
      "answer": "NVCC 协调宿主与设备代码的编译。设备代码可先生成 PTX 虚拟指令，再由 ptxas 针对目标 SM 生成 cubin，其中的机器指令可反汇编为 SASS。发布时 fatbin 可以同时装多个架构的 cubin 和 PTX。\\n\\n运行时优先使用兼容的设备代码，也可以由驱动将合适的 PTX 即时编译。要确认向量化、Tensor Core 指令或寄存器溢出，结合 ptxas 资源报告和 cuobjdump / nvdisasm 的 SASS 查看。"
    },
    {
      "question": "手撕 1×512 的 CUDA LayerNorm，γ、β、ε 都是标量，如何写索引、归约和启动配置？",
      "answer": "一行用一个 block，示例启动 128 个线程，每线程分 4 轮读 4 个元素。第 j 轮读 tid+128j，同一 Warp 的地址连续。把输入先留在寄存器，用 FP32 求均值，再求中心化后的平方和。方差除以 512，ε 加在开根号之前。\\n\\n每个 Warp 用 shuffle 归约，各 Warp 的 lane 0 写一个部分和到共享内存。第一个 Warp 再归约，跨 Warp 读取前后要同步。下例固定 128 个线程且 γ、β 为标量。只有一行时只能发一个 CTA，实际批量输入可让每行对应一个 CTA。",
      "example": {
        "text": "索引、两次归约和标量仿射变换的 CUDA 写法。共享缓冲区复用前，要确保上一轮结果已被所有线程读取。",
        "code": {
          "caption": "float 输入输出，固定 1 个 CTA、128 个线程",
          "text": "__device__ float warp_sum(float x) {\n    for (int d = 16; d > 0; d >>= 1)\n        x += __shfl_down_sync(0xffffffffu, x, d);\n    return x;\n}\n\n__device__ float block_sum(float x, float* partial) {\n    int lane = threadIdx.x % 32;\n    int warp = threadIdx.x / 32;\n    x = warp_sum(x);\n    if (lane == 0) partial[warp] = x;\n    __syncthreads();\n    if (warp == 0) {\n        float sum = warp_sum(lane < 4 ? partial[lane] : 0.f);\n        if (lane == 0) partial[0] = sum;\n    }\n    __syncthreads();\n    float result = partial[0];\n    __syncthreads();\n    return result;\n}\n\n__global__ void layer_norm(const float* x, float* y,\n                           float gamma, float beta, float eps) {\n    __shared__ float partial[4];\n    float values[4], sum = 0.f;\n    for (int j = 0; j < 4; ++j) {\n        values[j] = x[threadIdx.x + j * 128];\n        sum += values[j];\n    }\n    float mean = block_sum(sum, partial) / 512.f;\n    float squared = 0.f;\n    for (float& v : values) {\n        v -= mean;\n        squared += v * v;\n    }\n    float inv = rsqrtf(block_sum(squared, partial) / 512.f + eps);\n    for (int j = 0; j < 4; ++j)\n        y[threadIdx.x + j * 128] = values[j] * inv * gamma + beta;\n}\n\n// 调用处，x 和 y 均有 512 个元素\nlayer_norm<<<1, 128>>>(x, y, gamma, beta, eps);"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "feng-pony-infra-2",
  "company": "小马智行",
  "author": "小冯别放弃",
  "role": "AI Infra",
  "series": "feng-pony-infra",
  "title": "二面",
  "order": 2,
  "keywords": [
    "训练性能",
    "确定性",
    "算子融合",
    "滑动窗口"
  ],
  "sources": [
    {
      "label": "原帖 · 小马智行二面（平台标注含 AI 生成内容）",
      "url": "https://www.xiaohongshu.com/explore/6b1ebf9c000000000d004c54"
    },
    {
      "label": "NVIDIA CUDA Graphs",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/04-special-topics/cuda-graphs.html"
    },
    {
      "label": "PyTorch 可复现性",
      "url": "https://docs.pytorch.org/docs/stable/notes/randomness.html"
    },
    {
      "label": "PyTorch 数值精度",
      "url": "https://docs.pytorch.org/docs/stable/notes/numerical_accuracy.html"
    },
    {
      "label": "Nsight Systems 指南",
      "url": "https://docs.nvidia.com/nsight-systems/UserGuide/"
    }
  ],
  "questions": [
    {
      "question": "训练变慢，如何从一个 Step 定位到最值得优化的算子？",
      "answer": "固定模型、精度、有效 token、并行策略和硬件，预热后记录多个稳定 step。先分数据等待、前向、反向、优化器和通信，比较最快与最慢 rank。沿关键路径找不能被其他操作覆盖的时间，再按算子、shape 和调用次数聚合。\\n\\n对热点提取最小可复现实例，核对梯度和数值，单算子压测后回到整步看 tokens/s、峰值显存和长尾。通信前最后一个慢 rank 可能比累计耗时最高的 kernel 更值得先优化。"
    },
    {
      "question": "AI 辅助开发一次生成了过大的 PR，如何让改动可审查、可回退？",
      "answer": "先按依赖把正确性基线、核心实现、调度接入、性能优化拆成可独立验证的变更。每一步写清输入约束、选路条件、回退路径和验收证据。\\n\\n让工具列出每个文件与目标的对应关系，用原始实现做差分测试，重点人工检查异步生命周期、shape 边界、分布式顺序与错误处理。性能主张要有同条件测量和原始 trace。"
    },
    {
      "question": "训练算子和推理算子的优化重点有何区别？",
      "answer": "训练要同时优化前向、反向和保存的激活。减少一次前向写出，可能增加反向重算。还要看梯度精度、通信重叠和整步吞吐。推理要分别测 Prefill 与 Decode，前者常看大矩阵效率，后者还受小批、权重与 KV 带宽、CPU 发射和尾延迟影响。\\n\\n同一个融合在两类任务上都要对照真实 shape 分布。训练关心同等质量下的总收敛成本，服务关心延迟目标之内的吞吐。"
    },
    {
      "question": "CUDA Graph 能保证归约逐比特一致吗？怎样验证局部提速的端到端价值？",
      "answer": "Graph 记录节点和显式依赖，kernel 内部不同 CTA 的原子更新仍可能以不同顺序到达。可将部分和分别写入独立位置，再按固定次序归约，或对同一输出块使用有进度保证的顺序协议。回放时要保证计数器和临时缓冲正确初始化。\\n\\n若关键路径中占比 f 的阶段加速 s 倍，其他开销固定，整体加速上界可估为 1/(1−f+f/s)。例如 20% 的部分提速 2 倍，整体约 1.11 倍。实测要复核图捕获、回放和跨流重叠。"
    },
    {
      "question": "如何验证训练与推理结果一致？国产加速卡上的融合算子怎么做长稳测试？",
      "answer": "先对齐 checkpoint、token、位置、mask、精度、归一化参数和随机状态，在 teacher forcing 下对齐逐位置 logits。对局部偏差逐层二分，分别检查 Prefill、增量 Decode、缓存读写以及量化路径。训练侧还要对齐反向梯度和多步损失。\\n\\n长稳测试混合典型与边界 shape、变长批、并发流、图回放和多卡通信，周期性抽查参考结果。监控显存高水位、NaN/Inf、超时、性能漂移与设备错误。失败时保存 shape、输入种子、版本和步骤，按条件回退到已验证的实现。"
    },
    {
      "question": "手撕在线记录，如何找出全程在线、累计上传量恰好相差 D 且时长满足 K 的所有区间？",
      "answer": "把一段连续在线记录的边界编号为 i、j，i<j。区间取 [i,j)，时长为 t[j]−t[i]，上传量为 u[j]−u[i]。等间隔时可令 t[i]=i，长度就是 j−i。先按离线事件切段，指针在新段重置，禁止跨离线区间匹配。每段内时间和累计量都不降。\\n\\n固定右端 j，在历史边界 [段首,j) 中，设 v=u[j]−D，a 为首个 u[i]≥v 的位置，b 为首个 u[i]>v 的位置。所有满足恰好 D 的左端为 [a,b)，重复累计值会产生多组答案。没有满足条件的位置时，对应界取 j。\\n\\n时长至少 K 时，左端须满足 t[i]≤t[j]−K，令 c 为首个 t[i]>t[j]−K 的位置，输出 [a,min(b,c))。时长至多 K 时，令 d 为首个 t[i]≥t[j]−K 的位置，输出 [max(a,d),b)。两种约束都是区间求交，下界取最大，上界取最小。所有边界指针都单调前移，若输出 Z 对，时间为 O(n+Z)，最坏 Z 可达 Θ(n²)。",
      "example": {
        "text": "示例函数每次只处理一段连续在线记录，返回半开区间的两个边界。若题目用闭区间 [l,r] 编号，返回 (i,j−1) 即可。重复上传量和 D=0 时也需逐对输出。",
        "code": {
          "caption": "恰好 D，支持至少 K 或至多 K 两种时长约束",
          "text": "def pairs(t, u, D, K, at_least):\n    a = b = c = 0\n    for j in range(len(t)):\n        target = u[j] - D\n        while a < j and u[a] < target:\n            a += 1\n        while b < j and u[b] <= target:\n            b += 1\n        cutoff = t[j] - K\n        if at_least:\n            while c < j and t[c] <= cutoff:\n                c += 1\n            left, right = a, min(b, c)\n        else:\n            while c < j and t[c] < cutoff:\n                c += 1\n            left, right = max(a, c), b\n        for i in range(left, right):\n            yield i, j"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "feng-pony-infra-3",
  "company": "小马智行",
  "author": "小冯别放弃",
  "role": "AI Infra",
  "series": "feng-pony-infra",
  "title": "三面",
  "order": 3,
  "keywords": [
    "dQ 归约",
    "Triton",
    "数值验证",
    "分布式排障"
  ],
  "sources": [
    {
      "label": "原帖 · 小马智行三面",
      "url": "https://www.xiaohongshu.com/explore/6b1ec1b9000000000d03aa91"
    },
    {
      "label": "FA3 确定性写回与因果偏移",
      "url": "https://github.com/Dao-AILab/flash-attention/blob/main/hopper/mainloop_bwd_sm90_tma_gmma_ws.hpp#L550-L613"
    },
    {
      "label": "FA3 反向调度选择",
      "url": "https://github.com/Dao-AILab/flash-attention/blob/main/hopper/flash_bwd_launch_template.h#L78-L97"
    },
    {
      "label": "Triton Kernel 配置",
      "url": "https://triton-lang.org/main/python-api/generated/triton.Config.html"
    },
    {
      "label": "PyTorch 数值精度",
      "url": "https://docs.pytorch.org/docs/stable/notes/numerical_accuracy.html"
    },
    {
      "label": "PyTorch 分布式 Flight Recorder",
      "url": "https://docs.pytorch.org/tutorials/unstable/flight_recorder_tutorial.html"
    },
    {
      "label": "NCCL 与 CUDA Graph",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/usage/cudagraph.html"
    }
  ],
  "questions": [
    {
      "question": "确定性 dQ 哪一部分需要串行？并行度从哪里来？",
      "answer": "顺序写回方案把同一 batch、head 和 Q 块的贡献按固定次序提交。不同输出块仍能并行，各 KV 块的局部矩阵乘也可以并行。只有写同一目标的顺序受到约束。\\n\\n若等待时间太长，可以为不同 KV 组分配独立的 FP32 部分和，再用固定树合并。增加的并行度来自独立写入位置，成本是额外工作区、一次最终归约及更多访存。"
    },
    {
      "question": "因果注意力倒序写回时，怎样从正确的块开始并跳过无效区域？",
      "answer": "对每个 Q 块先按全局因果边界求可能有贡献的 KV 块范围。若有效块为 0、1、2，全局还有 3、4 两个完全不可见块，就让块 2 先写，再到 1、0。对有效块 n，等待的计数是 max_valid_n−n，第一位直接等 0。\\n\\nQ/K 长度不等时需计入实际对齐偏移。边界块内仍要逐元素掩码。局部滑窗可能从另一端也截掉一段，这时应调整计数映射，或为需要经过的空区间推进进度，防止其他 CTA 永久等待。"
    },
    {
      "question": "若把 KV 归约分成 4、8、16 组，怎么选？倒序遍历如何做消融？",
      "answer": "把组数看成可调参数。组数增加能给长序列或小 batch 提供更多独立工作，还可能让每组矩阵过小、部分和写回和最终合并变贵。选型时记录实际可并发 CTA、SM 活跃度、寄存器和共享内存、等待周期、HBM 字节、工作区峰值和反向总时长。\\n\\n固定输入与逻辑归约规则，先比较正排和倒排的调度效果，再独立扫描组数和 Tile。若同时换了浮点累加次序，要另测数值差异与多次执行的稳定性。比较是否缩短了最慢工作链和整步耗时。"
    },
    {
      "question": "性能基准用同 shape 换数据，还是同一批数据换 shape？",
      "answer": "两组分别控制不同变量。固定 shape 和布局、切换数值分布、稀疏度与 mask，能发现数据依赖的慢路径或精度问题。改变 shape 时可固定生成规则、复用同一大张量的切片，记录 stride、对齐和有效 token 数，避免把数据搬运混进测量。\\n\\n覆盖整 Tile、差一位、极短、极长与变长 batch。预热后用设备事件计时，区分冷编译和稳定执行，交替跑基线与候选，报告分位数及实际 workload 加权收益。"
    },
    {
      "question": "开源算子、手写 Triton 和原版回退如何组织？Tile Padding 为什么影响性能？",
      "answer": "先确定算子对 dtype、stride、shape、因果性、确定性和设备能力的支持表。已覆盖形状优先选通过验证且足够快的后端。高频特殊形状可写 Triton，未覆盖的输入回到参考实现。区分可预知的能力缺失和实际运行错误，避免在发生异步错误后直接重用已受影响的上下文。\\n\\nTile 尾部要对读写和归约做正确掩码。求和的无效项取 0，最大值归约取 −∞。若长度刚过分块边界，可能多发一整块工作。按常见 shape 扫 Tile、num_warps 与 num_stages，记录有效元素比例和寄存器开销。"
    },
    {
      "question": "BF16、FP16、FP32 如何统一做正确性验证？什么时候检查逐比特一致？",
      "answer": "BF16 有 8 位指数和 7 位显式尾数，FP16 是 5 和 10，FP32 是 8 和 23。BF16 动态范围接近 FP32，同数量级下的精细分辨率通常低于 FP16。验证前要固定累加 dtype、TF32、舍入规则、输入和随机状态。\\n\\n同硬件、同软件环境、同一执行路径要求确定性时，重复运行比较原始位模式。跨实现或跨精度时，用高精度参考和 |误差|≤atol+rtol×|参考值|，另查 NaN/Inf、接近零的位置、最大误差与误差分布。训练算子还要检验反向和多步收敛。"
    },
    {
      "question": "RL 训练随机 Hang，怎么找到最早卡住的环节？",
      "answer": "先按请求 ID、策略版本、训练 step 和 rank 串起 Rollout、工具、打分、样本队列、训练和权重同步。看最后一次成功心跳、各队列在途数和谁在等谁。采样组凑不齐、背压环路或某个 rank 提前退出，都可能让其余卡最终卡在通信。\\n\\n保留各 rank 的线程栈、设备时间线、collective 序号与输入 shape，找出第一处分歧。检查是否有 rank 卡在上一段计算或收到异步设备错误，再判断是否为链路问题。重放时固定样本顺序、批形状和通信组。"
    },
    {
      "question": "网络结构固定，只有 CUDA Graph、TP 和某个 Kernel 同时开启时才挂，怎么复现定位？",
      "answer": "保存最小触发批次、实际长度、地址布局、图桶、rank 映射和并发时序。对 Graph 开关、TP 单卡或多卡、候选 kernel 或参考 kernel 做 2×2×2 消融，记录重复次数和首次失败位置。模型结构固定时，输入形状、缓存位置与流间依赖仍会变化。\\n\\n比较各 rank 图捕获和回放的 collective 顺序、通信组、count、dtype 及跨流事件，确认图用到的地址稳定、临时区和计数器每轮正确复位。再用 Flight Recorder 与 GPU trace 对齐最后一次共同完成的操作，检查候选 kernel 是否越界、提前返回或有未满足的屏障。"
    }
  ]
});

interviewRounds.push({
  "id": "nailong-xhs-training",
  "author": "奶龙在infra",
  "company": "小红书",
  "role": "训练 Infra（中台）",
  "series": "nailong-xhs-training",
  "title": "技术面",
  "order": 1,
  "keywords": [
    "训练排障",
    "Megatron",
    "ZeRO",
    "RLHF"
  ],
  "sources": [
    {
      "label": "原帖 · 小红书训练中台",
      "url": "https://www.xiaohongshu.com/explore/6ac9e50b00000000120394b3"
    },
    {
      "label": "Nsight Systems",
      "url": "https://docs.nvidia.com/nsight-systems/UserGuide/"
    },
    {
      "label": "Megatron 并行策略",
      "url": "https://docs.nvidia.com/megatron-core/developer-guide/latest/user-guide/parallelism-guide.html"
    },
    {
      "label": "DeepSpeed ZeRO",
      "url": "https://deepspeed.readthedocs.io/en/latest/zero3.html"
    },
    {
      "label": "Transformer 原论文",
      "url": "https://arxiv.org/abs/1706.03762"
    },
    {
      "label": "InstructGPT 论文",
      "url": "https://arxiv.org/abs/2203.02155"
    }
  ],
  "questions": [
    {
      "question": "训练 Step 变慢，怎么确认卡在数据加载？Nsight 和人工打点怎么配合？",
      "answer": "给取 batch、解码增强、H2D、前反向、梯度通信和优化器加 NVTX 区间，用 Nsight Systems 对齐 CPU 线程、CUDA 调用和 GPU 时间线。若 GPU 空窗与等待下一批数据重合，再用已驻留 GPU 的合成数据替换输入，看整步是否缩短。\\n\\n人工打点能保留样本长度、队列深度、命中率等业务语义。计 GPU 时间用 CUDA event，集中同步读取，避免在每段打点时强制同步而破坏重叠。多卡还要找最先卡住的 rank。"
    },
    {
      "question": "训练框架如何在 Megatron 与 DeepSpeed 间选型？",
      "answer": "先列出模型架构、卡间拓扑、优化器状态、目标序列长度和 checkpoint 兼容约束。复杂 TP、PP、CP、EP 组合可优先评估 Megatron Core。希望在现有训练代码上分片状态或做 CPU/NVMe offload 时，可先验证 DeepSpeed ZeRO。两套生态的能力有交集。\\n\\n以相同精度、全局有效 batch 和序列长度比较 tokens/s、峰值显存、通信暴露时间、恢复耗时及收敛，避免只用单个 kernel 的峰值选框架。"
    },
    {
      "question": "ZeRO 三个阶段各切什么？TP、PP、CP、SP、EP 分别解决什么瓶颈？",
      "answer": "ZeRO-1 在数据并行组内切优化器状态，ZeRO-2 继续切梯度，ZeRO-3 再切参数。第三阶段计算前要收集当前参数组，峰值还取决于展开、预取和激活。\\n\\nTP 切层内矩阵，PP 按层切分，CP 跨卡处理同一条长序列的注意力。Megatron 的 SP 让归一化等操作只持有部分序列激活，配合 TP 的 Reduce-Scatter 和 All-Gather。EP 分布专家，用 token 分发与合并交换数据。"
    },
    {
      "question": "Attention 为什么把点积除以 √dₖ？",
      "answer": "若 Q、K 各维近似独立、均值为 0、方差为 1，dₖ 个乘积的和具有约 dₖ 的方差。除以 √dₖ 后分数尺度回到常数量级，减轻头维变大导致的 softmax 过早饱和。实际分布未必满足这些假设，这个推导说明缩放的量级。"
    },
    {
      "question": "经典 RLHF 的训练链路怎么走？",
      "answer": "先用示范数据做 SFT，再收集同一提示词下多个回答的偏好排序，训练奖励模型。策略生成回答后由奖励模型打分，经典 PPO 路径还会用参考模型构造 KL 约束，并用价值估计计算优势，更新策略和价值模型。\\n\\n系统上要协调 rollout、打分、训练和权重同步。既看有效样本吞吐和策略版本差，也看 KL、奖励异常与独立评测，防止只优化奖励模型的偏好。"
    },
    {
      "question": "手撕三数之和，怎样找出全部不重复的零和三元组？",
      "answer": "先排序，依次固定第一个数，跳过相同起点。剩余区间用左右指针求两数和。总和小于 0 就右移左指针，大于 0 就左移右指针。命中时记录三元组，移动两端并跳过重复值。起点已大于 0 时可提前结束。\\n\\n时间 O(n²)，除排序与结果外只需常数额外空间。注意全零、长度不足 3、重复值，以及固定宽度整数求和溢出。"
    }
  ]
});

interviewRounds.push({
  "id": "nailong-dcd-1",
  "author": "奶龙在infra",
  "company": "懂车帝",
  "role": "AI Infra",
  "series": "nailong-dcd-infra",
  "title": "一面",
  "order": 1,
  "keywords": [
    "分布式并行",
    "Ring All-Reduce",
    "Roofline",
    "算法"
  ],
  "sources": [
    {
      "label": "原帖 · 懂车帝一面",
      "url": "https://www.xiaohongshu.com/explore/6ac2402b000000001a02a97a"
    },
    {
      "label": "Megatron 并行策略",
      "url": "https://docs.nvidia.com/megatron-core/developer-guide/latest/user-guide/parallelism-guide.html"
    },
    {
      "label": "NCCL Tests 通信量口径",
      "url": "https://github.com/NVIDIA/nccl-tests/blob/master/doc/PERFORMANCE.md"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    },
    {
      "label": "Nsight Compute 性能指南",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "DP、TP、PP、SP、CP、EP 分别切什么，通信发生在哪里？",
      "answer": "DP 按样本分工，常规 DDP 在反向做梯度 All-Reduce。TP 按层内张量分片，行并行输出需要求和。PP 把连续层放到不同 stage，前向传激活，反向传激活梯度。\\n\\nMegatron SP 在 TP 组内沿序列分摊部分激活，常用 Reduce-Scatter 与 All-Gather 切换布局。CP 对同一序列分片，Attention 需要交换 KV 或汇总各片的局部结果。EP 按专家分布，常用 All-to-All 做 token 分发和回收。"
    },
    {
      "question": "Ring All-Reduce 为什么要 2(p−1) 步，单卡通信量如何推导？",
      "answer": "把 S 字节的张量分成 p 块。Reduce-Scatter 沿环传递并累加，每卡每步发 S/p，p−1 步后各持一块完整结果。All-Gather 再走 p−1 步，把结果拼齐。\\n\\n单卡发送 2(p−1)S/p，接收等量。全组单向发送 2(p−1)S。理想耗时约为 2(p−1)α+2(p−1)S/(pB)，α 是单步启动时延，B 是有效单向带宽。小消息更易受步数影响。"
    },
    {
      "question": "如何用 Roofline 判断一个 Kernel 的优化方向？",
      "answer": "设算术强度 I=运算量÷实际访存字节数，给定存储层带宽 B，性能上限约为 min(峰值算力，I×B)。接近带宽斜线时优先做复用、合并访存和融合，接近算力平台时看矩阵指令与 Tile 利用率。\\n\\n如果离两条线都远，再看并行度、依赖链、分支、低效访存和同步。比较时要用对应 dtype 的峰值，带宽与流量必须指向同一存储层。"
    },
    {
      "question": "SM、Block、Warp 和 Tensor Core 分别承担什么角色？",
      "answer": "Grid 由线程块组成，一个普通 CTA 在一个 SM 上执行，SM 可同时驻留多个 CTA。线程以 32 个为一个 Warp，Warp 调度器选择已就绪的指令发射。寄存器与共享内存使用量会限制并发驻留。\\n\\nTensor Core 是矩阵乘加单元。Warp 或架构规定的线程组按指令布局提供数据并发起计算。提高占用率可以帮助隐藏延迟，还要保证矩阵规模、搬运与依赖关系能让计算单元持续工作。"
    },
    {
      "question": "两个鸡蛋、100 层楼，怎样保证最坏情况下用最少次数找到临界楼层？",
      "answer": "保证最坏 t 次时，第一次最多从第 t 层扔。碎了还剩一个蛋和 t−1 次，可以从下面逐层检查。没碎就再上 t−1 层，然后上 t−2 层，每次给碎后的线性搜索留下足够次数。\\n\\n最多覆盖 t(t+1)/2 层。13 次只覆盖 91 层，14 次可覆盖 105 层，所以答案是 14 次。第一枚蛋可依次试 14、27、39、50……最后一跳封顶到 100。"
    },
    {
      "question": "手撕课程表，如何判断所有课能否修完？",
      "answer": "先修课指向后续课，建立邻接表和入度。把所有入度为 0 的课入队，每取出一门就让后继入度减一，新变为 0 的继续入队。最终处理数等于课程总数则可完成，否则仍有环。\\n\\n时间和空间都是 O(V+E)。若还要求一个可行选课顺序，返回出队序列。没有先修边的独立课程也要计入总数。"
    }
  ]
});

interviewRounds.push({
  "id": "nailong-dcd-2",
  "author": "奶龙在infra",
  "company": "懂车帝",
  "role": "AI Infra",
  "series": "nailong-dcd-infra",
  "title": "二面",
  "order": 2,
  "keywords": [
    "训练平台",
    "调度优化",
    "集群利用率"
  ],
  "sources": [
    {
      "label": "原帖 · 懂车帝二、三面",
      "url": "https://www.xiaohongshu.com/explore/6ac449c5000000001802e2cc"
    },
    {
      "label": "Kueue 集群队列",
      "url": "https://kueue.sigs.k8s.io/docs/concepts/cluster_queue/"
    },
    {
      "label": "Kubernetes 调度与亲和性",
      "url": "https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/"
    }
  ],
  "questions": [
    {
      "question": "训练平台最核心的职责是什么？怎么衡量做得好不好？",
      "answer": "把资源供给、作业调度和训练运行时串起来，让用户的任务在给定成本和时间内稳定完成。控制面负责资源清单、配额、排队、优先级与放置。执行面负责环境、数据、通信、启动、故障检测和 checkpoint 恢复。\\n\\n按任务拆等待、启动、有效训练、回滚和恢复时间。指标看任务完成时间、排队分位数、成功率、有效训练卡时占比和达到同一模型质量的成本。"
    },
    {
      "question": "已有 Kubernetes 和队列工具，训练调度还有哪些优化空间？",
      "answer": "多卡任务既要凑齐资源，还受卡型、NVLink 域、网卡和数据位置影响。可以先做整组准入，再按拓扑放置，减少跨慢链路的频繁通信。短任务可在不推迟大作业预约的前提下回填空档。\\n\\n从历史 trace 比较排队、碎片、跨机通信耗时、抢占浪费和租户公平性。对不同优先级做灰度，观察完成时间与有效卡时，避免只追求分配率。"
    }
  ]
});

interviewRounds.push({
  "id": "nailong-dcd-3",
  "author": "奶龙在infra",
  "company": "懂车帝",
  "role": "AI Infra",
  "series": "nailong-dcd-infra",
  "title": "三面",
  "order": 3,
  "keywords": [
    "RoPE",
    "混合注意力",
    "显存估算",
    "训练并行"
  ],
  "sources": [
    {
      "label": "原帖 · 懂车帝二、三面",
      "url": "https://www.xiaohongshu.com/explore/6ac449c5000000001802e2cc"
    },
    {
      "label": "RoFormer 论文",
      "url": "https://arxiv.org/abs/2104.09864"
    },
    {
      "label": "Qwen3.5-35B-A3B 模型卡",
      "url": "https://huggingface.co/Qwen/Qwen3.5-35B-A3B"
    },
    {
      "label": "NVIDIA H20 显存规格",
      "url": "https://docs.nvidia.com/datacenter/tesla/mig-user-guide/latest/supported-gpus.html"
    },
    {
      "label": "DeepSpeed 训练显存估算",
      "url": "https://deepspeed.readthedocs.io/en/stable/memory.html"
    },
    {
      "label": "ZeRO 分片与卸载",
      "url": "https://deepspeed.readthedocs.io/en/latest/zero3.html"
    }
  ],
  "questions": [
    {
      "question": "RoPE 如何让 Q、K 的点积包含相对位置信息？",
      "answer": "把通道按二维分组，对位置 m 的 Q、位置 n 的 K 分别乘上不同频率的旋转矩阵 Rₘ、Rₙ。点积变为 qᵀRₘᵀRₙk=qᵀRₙ₋ₘk，于是每对通道的旋转角只与相对距离有关。\\n\\n增量推理要让新 Q 和缓存 K 使用一致的位置约定与频率缩放。相对位置性质本身无法保证在任意更长上下文上的质量。"
    },
    {
      "question": "Transformer 的计算复杂度如何拆？混合注意力能减少哪部分？",
      "answer": "设序列长 L、隐藏维 H、FFN 中间维 F。每层投影约 O(LH²)，稠密 QKᵀ 和 PV 合计约 O(L²H)，FFN 约 O(LHF)。FlashAttention 主要减少中间结果读写。\\n\\n混合架构可以让部分层使用滑窗、线性注意力或递归状态，另一些层保留全局 Attention。窗口宽 W 时局部注意力约 O(LWH)。只要仍有固定比例的全局稠密层，总体随 L 的渐近增长还包含二次项。"
    },
    {
      "question": "海量数据训练如何保证输入吞吐、样本覆盖和断点恢复？",
      "answer": "先清洗、去重、按可定位的大分片存储并保存样本索引。数据并行 rank 之间分样本，一个模型并行组内按执行要求共享输入。用确定性种子和全局游标记录 shuffle、采样与 packing 状态。\\n\\n调预取、并行解码、长度分桶与异步 H2D，记录每步有效 token 和最慢 rank 的数据等待。checkpoint 同步保存模型、优化器、随机状态与数据进度，恢复时核对已消费样本，特别关注 world size 变化。"
    },
    {
      "question": "4 张 H20 能否训练 35B Qwen？全参数 AdamW 的显存账怎么算？",
      "answer": "先确认每卡容量和训练方式。按 4×96 GB H20、35B 总参数估算，BF16 权重 70 GB、BF16 梯度 70 GB、FP32 主权重 140 GB、Adam 一二阶矩 280 GB，常驻状态合计约 560 GB。即使四卡完全均分，每卡也约 140 GB，尚未计算激活、临时参数和通信缓冲。\\n\\n若实际指 Qwen3.5-35B-A3B，每 token 激活约 3B 参数主要影响计算量。全参训练要为全部可训练专家维护状态。按上述假设，GPU 内全参 AdamW 放不下，需增加容量、卸载部分状态或改变训练方案。"
    },
    {
      "question": "同样 4 张 H20，若做 LoRA 或允许卸载，如何选并行方式并估通信？",
      "answer": "LoRA 冻结基座，优化器状态和梯度主要跟适配器规模有关。若约 70 GB 的 BF16 基座加激活与工作区能在单卡容纳，可先用 DP4 提高吞吐，梯度同步只覆盖可训练参数。长序列再评估激活重算、基座分片或低比特基座。\\n\\n全参且允许卸载时，可试 ZeRO-3/FSDP 分片加 CPU optimizer offload，单独核算主存、PCIe 和 CPU 更新耗时。以每轮两次参数 All-Gather 和一次梯度 Reduce-Scatter 为例，四卡 Ring 每卡发送约 3/4×(2P+G)，P、G 为对应通信精度的完整参数和梯度字节。TP 可分摊大层但引入层内通信，MoE 的 EP 另有 token 交换成本。"
    }
  ]
});

interviewRounds.push({
  "id": "nailong-teg-1",
  "author": "奶龙在infra",
  "company": "腾讯 TEG",
  "role": "大规模资源调度",
  "series": "nailong-teg-scheduling",
  "title": "一面",
  "order": 1,
  "keywords": [
    "Quota",
    "资源准入",
    "图遍历"
  ],
  "sources": [
    {
      "label": "原帖 · 腾讯 TEG 一、二面",
      "url": "https://www.xiaohongshu.com/explore/6ac71ce0000000001a029c63"
    },
    {
      "label": "Kubernetes ResourceQuota",
      "url": "https://kubernetes.io/docs/concepts/policy/resource-quotas/"
    },
    {
      "label": "Kueue ClusterQueue",
      "url": "https://kueue.sigs.k8s.io/docs/concepts/cluster_queue/"
    }
  ],
  "questions": [
    {
      "question": "多租户训练集群的 Quota 应该包含什么？如何设计共享和借用？",
      "answer": "按组织、团队和队列建立归属，区分 GPU 型号与数量、CPU、内存、临时存储及并发任务上限。记录名义额度、已预留、已运行和可借用额度，预留转为运行时避免重复扣账。\\n\\nKubernetes ResourceQuota 可限制命名空间的资源请求。需要跨队列借用时，可用 Kueue 等机制按资源类型和共享组设置名义份额、借用上限与回收策略。高优任务到来时，要考虑回收宽限期和 checkpoint 成本。"
    },
    {
      "question": "多个作业并发提交，如何防止超卖与额度泄漏？",
      "answer": "准入时以任务唯一 ID 做幂等预留，在同一事务或带版本检查的更新里完成余额校验和扣减。整组调度的作业按组预留。放置失败、超时或取消时释放。\\n\\n用控制器周期性对账，对照真实的运行、终止与待调度状态修复孤儿预留。即使额度充足，也要单独检查 GPU 拓扑和节点可放置性。"
    },
    {
      "question": "手撕岛屿数量，如何避免重复计数和递归栈溢出？",
      "answer": "按上下左右四连通为例，扫描网格。遇到尚未访问的陆地就计数加一，用队列或显式栈遍历整块连通域。入队时立即标记，防止多个邻居重复入队。\\n\\n每格至多处理一次，时间 O(行数×列数)，最坏辅助空间同阶。能修改原图时可将访问过的陆地改为水，不能修改时用 visited。"
    }
  ]
});

interviewRounds.push({
  "id": "nailong-teg-2",
  "author": "奶龙在infra",
  "company": "腾讯 TEG",
  "role": "大规模资源调度",
  "series": "nailong-teg-scheduling",
  "title": "二面",
  "order": 2,
  "keywords": [
    "RayJob",
    "弹性调度",
    "前缀和"
  ],
  "sources": [
    {
      "label": "原帖 · 腾讯 TEG 一、二面",
      "url": "https://www.xiaohongshu.com/explore/6ac71ce0000000001a029c63"
    },
    {
      "label": "KubeRay 自动扩缩容",
      "url": "https://docs.ray.io/en/latest/cluster/kubernetes/user-guides/configuring-autoscaling.html"
    },
    {
      "label": "RayJob 生命周期",
      "url": "https://docs.ray.io/en/latest/kuberay/getting-started/rayjob-quick-start.html"
    }
  ],
  "questions": [
    {
      "question": "RayJob 的弹性扩缩容是怎样从任务需求传递到 Pod 的？",
      "answer": "RayJob 管理作业提交与关联集群的生命周期。Ray Autoscaler 观察尚未满足的 task、actor、placement group 逻辑资源需求，在 worker group 的上下限内请求增减节点。KubeRay Operator 负责创建或删除相应 Worker Pod，再由 Kubernetes 进行节点放置。\\n\\n如果 Pod 创建后长期 Pending，要检查物理节点容量、配额和调度约束，必要时由节点层的扩容器补机器。空闲缩容要检查存活 actor、引用中的对象和最小副本数。"
    },
    {
      "question": "为什么给运行中的分布式训练任务增加 Ray Worker，吞吐未必有变化？",
      "answer": "物理容量增加后，固定 world size 的进程组仍按旧成员运行。训练层需要支持弹性，在安全点保存状态，重建进程组与数据分片，必要时调整梯度累积和学习率。\\n\\n对固定规模任务，可以先把新增资源用于其他作业或独立 Rollout。评估弹性时要扣除重启、状态重分发和预热成本。"
    },
    {
      "question": "手撕任意连续子数组和的最大绝对值，为什么只用一次扫描？",
      "answer": "令 P[0]=0，子数组 [i,j) 的和是 P[j]−P[i]。取绝对值后，最大值一定是所有前缀和中的最大值减最小值，两个极值谁先出现都可以。\\n\\n维护滚动前缀和与历史最大、最小值，初始都为 0。时间 O(n)，额外空间 O(1)。若要返回区间，保存极值的下标并按先后排列。"
    }
  ]
});

interviewRounds.push({
  "id": "nailong-minimax-intern-1",
  "author": "奶龙在infra",
  "company": "MiniMax",
  "role": "AI Infra 实习",
  "series": "nailong-minimax-intern",
  "title": "一面",
  "order": 1,
  "keywords": [
    "分布式排障",
    "RayJob",
    "混部",
    "调度预检"
  ],
  "sources": [
    {
      "label": "原帖 · MiniMax 实习一面",
      "url": "https://www.xiaohongshu.com/explore/6acc53670000000015014a1e"
    },
    {
      "label": "Nsight Systems",
      "url": "https://docs.nvidia.com/nsight-systems/UserGuide/"
    },
    {
      "label": "KubeRay 自动扩缩容",
      "url": "https://docs.ray.io/en/latest/cluster/kubernetes/user-guides/configuring-autoscaling.html"
    },
    {
      "label": "Kubernetes Dry Run",
      "url": "https://kubernetes.io/docs/reference/using-api/api-concepts/"
    },
    {
      "label": "节点亲和与反亲和",
      "url": "https://kubernetes.io/docs/concepts/scheduling-eviction/assign-pod-node/"
    },
    {
      "label": "NVIDIA MIG 支持范围",
      "url": "https://docs.nvidia.com/datacenter/tesla/mig-user-guide/latest/supported-gpus.html"
    }
  ],
  "questions": [
    {
      "question": "分布式训练出现慢 Step，如何用 Nsight 找到最先落后的 rank？",
      "answer": "标记相同 step、micro-batch 和 collective 序号，校准多机时间线后比较每个 rank 到达通信点的时刻。若只有一个 rank 晚到，其他卡长时间停在 NCCL，先查晚到卡之前的数据、计算和同步。若基本同时进入却全部很慢，再查链路、拓扑与通信负载。\\n\\n用小窗口采集，和正常 step 做对照。对可疑算子再测 HBM 吞吐、算力利用率和寄存器压力。"
    },
    {
      "question": "夜间集群负载很低，RayJob 为什么没缩？如何安全回收？",
      "answer": "先看 Ray 的逻辑资源请求、存活 actor、placement group 和仍被引用的对象。GPU 利用率低的 Worker 也可能仍被应用持有。检查 minReplicas 和 idleTimeoutSeconds，确认作业结束后是否配置独占 RayCluster 清理。\\n\\n夜间可以降低保底容量，先停止新任务、排空或保存训练状态，再回收空闲 Worker。区分共享集群与作业专属集群，回收后跟踪节省卡时和次日冷启动损失。"
    },
    {
      "question": "在线推理和离线训练混部，哪些资源要隔离？",
      "answer": "先给在线业务设延迟预算和保留容量。CPU、内存用资源请求、限制和节点策略控制。GPU 可独占，或在支持的设备上用 MIG 切分。还要考虑共享网卡、PCIe、存储带宽和 NUMA 邻近性。\\n\\n离线任务优先选择可中断、恢复快的工作，配合优先级和回收宽限。用压测观察推理 P99、训练 step 抖动以及故障恢复时的带宽冲击。"
    },
    {
      "question": "Quota Dry Run 可以判断任务一定能启动吗？亲和性怎么检查？",
      "answer": "Kubernetes 服务端 dry-run 可执行适用的校验、默认值和准入逻辑，能在相应对象创建时发现部分配额或策略问题。提交自定义 Job 对象时，还要考虑后续控制器实际生成的 Pod 请求。\\n\\n判断能否放下整组 Pod，需要对节点快照运行资源过滤、硬性亲和与反亲和、污点容忍、GPU 与拓扑约束，再检查整组组合是否可行。预检不占用资源，正式调度仍要做原子预留和失败回滚。"
    },
    {
      "question": "大规模训练的启动检查如何控制耗时？",
      "answer": "把镜像、驱动、GPU 型号、节点健康和缓存状态等稳定检查前移，按版本与时效缓存。作业启动时再核对本次分配的设备、挂载、权限、rank 元数据和组网，按风险选择小规模通信探测。\\n\\n独立检查可以并发，网络和存储探测要限流，防止同时启动造成拥塞。按阶段记录 P50/P99 与失败拦截率，比较检查成本和避免浪费的卡时。"
    }
  ]
});

interviewRounds.push({
  "id": "nailong-kuaishou-infra",
  "author": "奶龙在infra",
  "company": "快手",
  "role": "AI Infra",
  "series": "nailong-kuaishou-infra",
  "title": "技术面",
  "order": 1,
  "keywords": [
    "Kubernetes",
    "Ray",
    "NCCL Tests",
    "Go 并发"
  ],
  "sources": [
    {
      "label": "原帖 · 快手技术面",
      "url": "https://www.xiaohongshu.com/explore/6ad31f87000000000b0075aa"
    },
    {
      "label": "Kubernetes Pod 生命周期",
      "url": "https://kubernetes.io/docs/concepts/workloads/pods/pod-lifecycle/"
    },
    {
      "label": "Init Containers",
      "url": "https://kubernetes.io/docs/concepts/workloads/pods/init-containers/"
    },
    {
      "label": "Downward API",
      "url": "https://kubernetes.io/docs/concepts/workloads/pods/downward-api/"
    },
    {
      "label": "Kubernetes 服务发现",
      "url": "https://kubernetes.io/docs/concepts/services-networking/dns-pod-service/"
    },
    {
      "label": "KubeRay 概览",
      "url": "https://docs.ray.io/en/latest/kuberay/index.html"
    },
    {
      "label": "NCCL Tests",
      "url": "https://github.com/NVIDIA/nccl-tests"
    },
    {
      "label": "Go 语言规范",
      "url": "https://go.dev/ref/spec"
    }
  ],
  "questions": [
    {
      "question": "训练任务用整机还是非整机调度，怎么选？",
      "answer": "高频 TP、EP 或需要稳定集合通信的作业适合优先占用同一高速互联域，整机调度也便于隔离网卡、CPU、PCIe 和存储争用。单卡、小规模或通信弱的任务适合用零散资源回填。\\n\\n先查 GPU 互联、GPU 到 NIC 与 NUMA 的真实拓扑，再比较排队时长、有效吞吐和资源碎片。有时一台机器上存在多个独立互联域，整机也要进一步检查放置。"
    },
    {
      "question": "一个训练 Pod 从提交到完成经历什么？集群和 Pod 分别负责哪些事？",
      "answer": "控制器按 Job 规格创建 Pod，经 API 准入后由调度器选择节点，kubelet 通过运行时准备网络、挂载、镜像和设备，执行普通 init containers 后启动主容器。主进程完成或失败后进入相应终态，重启或重建由策略和上层控制器决定。\\n\\n集群负责资源与故障域放置、服务发现和作业级协调。Pod 内负责本地初始化、训练进程与状态上报。Running 只描述生命周期阶段，进程组是否就绪还要看实际健康与 rendezvous。"
    },
    {
      "question": "训练启动前的检查放在哪里？环境变量怎么注入？",
      "answer": "静态配置用 ConfigMap，引入凭据用 Secret，可用 Downward API 提供 Pod 名、命名空间等元数据。rank、world size 和 rendezvous 地址由作业控制器或 launcher 按实际成员生成。\\n\\n节点健康可由集群级组件持续监控。Pod 内的普通 init container 适合检查挂载、依赖和本地配置，再把动态配置写到共享卷交给主容器。一个容器内的 export 仅对它自己的进程树生效。"
    },
    {
      "question": "Ray Head 与 Worker 各做什么？作业结束后怎样避免资源残留？",
      "answer": "Head 承载 GCS 等集群控制服务，Worker 上的 Ray 进程执行 task、actor，并管理本地资源和对象。KubeRay 把这些节点映射到 Pod。RayJob 负责把作业提交到相应集群。\\n\\n运行中按逻辑需求和空闲状态调 Worker。结束时先回收作业持有的 actor、对象和 placement group，再按专属集群的清理策略回收 RayCluster。共享集群要保留其他作业的资源。"
    },
    {
      "question": "多机 NCCL Tests 的 Pod 如何发现对方，进程如何加入同一通信组？",
      "answer": "可以用具备稳定标识的 Worker Pod 与 Headless Service 建立 DNS 名单，或由控制器收集实际地址生成 hostfile。训练组先确定节点列表、每节点进程数和 GPU 绑定。要避免所有 Pod 同时等待对方 Ready 才能发现彼此。\\n\\n以启用 MPI 的 nccl-tests 为例，launcher 在各节点启动进程，MPI 协调 rank 与引导信息，进程再建立 NCCL communicator。排障分开检查 DNS、端口与启动路径，以及后续真正承载数据的 RDMA、网卡和 GPU 拓扑。"
    },
    {
      "question": "手撕 Go 两个 goroutine 交替打印 1 到 n，如何避免最后一次发送死锁？",
      "answer": "用两个无缓冲 channel 传递执行权。奇数协程先收到令牌，打印后发给偶数协程，反之亦然。最后一个数打印完成就退出，主协程用 WaitGroup 等双方结束。n≤0 时提前返回，防止首次发令牌时无人接收。",
      "example": {
        "text": "两个 goroutine 分别从 1 和 2 开始，每次递增 2。只有还有下一个数时才移交令牌。",
        "code": {
          "caption": "Go 示例，使用 fmt 和 sync",
          "text": "func alternate(n int) {\n    if n <= 0 {\n        return\n    }\n    odd, even := make(chan struct{}), make(chan struct{})\n    var wg sync.WaitGroup\n    run := func(start int, in <-chan struct{}, out chan<- struct{}) {\n        defer wg.Done()\n        for i := start; i <= n; i += 2 {\n            <-in\n            fmt.Println(i)\n            if i < n {\n                out <- struct{}{}\n            }\n        }\n    }\n    wg.Add(2)\n    go run(1, odd, even)\n    go run(2, even, odd)\n    odd <- struct{}{}\n    wg.Wait()\n}"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "zhou-agibot-rl-1",
  "author": "陪小周在coding",
  "role": "AI Infra（机器人强化学习）",
  "company": "智元机器人",
  "series": "zhou-agibot-rl",
  "title": "一面",
  "order": 1,
  "keywords": [
    "PPO 与 GRPO",
    "策略更新",
    "显存",
    "性能分析"
  ],
  "sources": [
    {
      "label": "小红书原帖 · 智元机器人多轮复盘",
      "url": "https://www.xiaohongshu.com/explore/6b2b2a70000000000a03dcb3"
    },
    {
      "label": "PPO 论文",
      "url": "https://arxiv.org/abs/1707.06347"
    },
    {
      "label": "DeepSeekMath 的 GRPO",
      "url": "https://arxiv.org/abs/2402.03300"
    },
    {
      "label": "verl 训推概率校正",
      "url": "https://verl.readthedocs.io/en/latest/algo/rollout_corr.html"
    },
    {
      "label": "verl 性能调优",
      "url": "https://verl.readthedocs.io/en/latest/perf/perf_tuning.html"
    }
  ],
  "questions": [
    {
      "question": "RL 和 SFT 各自用什么监督信号？",
      "answer": "SFT 用示范样本的目标输出监督模型。离散生成常用交叉熵，连续动作可以做动作回归或学习分布似然。RL 通过策略与环境交互获得奖励，用长期回报指导更新。机器人可先用示范学基本动作，再通过环境反馈优化成功率和动作代价。"
    },
    {
      "question": "PPO 和 GRPO 的核心区别是什么？",
      "answer": "PPO 常训练价值网络作为基线，用 GAE 估计每步优势。策略更新看新旧策略对已采动作的概率比，用裁剪抑制过大的有利更新。GRPO 对同一输入采多条回答，按组内相对奖励估计优势，可以省去独立的价值模型。\n\nGRPO 会增加同一输入的采样量。整组奖励都相同时，常见的组内标准化几乎没有区分信号。迁移到机器人连续控制，还要考虑重复试验的代价和时序信用分配。"
    },
    {
      "question": "On-policy 与 Off-policy 怎么区分？PPO 为什么能复用一批数据？",
      "answer": "看行为策略与被优化策略的关系。PPO 冻结旧策略采样，在新鲜的这批数据上有限次更新，用新旧概率比、裁剪和 KL 监控限制漂移，接着刷新样本。Off-policy 方法允许使用其他策略或回放池的轨迹，并依算法处理分布差异。"
    },
    {
      "question": "同步和异步 RL 训练如何取舍？",
      "answer": "同步模式等一轮采样完成后统一更新，版本容易对齐，慢环境可能拖住整个批次。异步模式让采样、打分和学习并行推进，减少空转，但轨迹可能来自较旧的策略。记录权重版本与行为 log-prob，限制最大滞后，监控概率比和有效样本量，必要时校正或丢弃过旧样本。"
    },
    {
      "question": "RL 的显存预算怎么拆？GRPO 能省多少？",
      "answer": "按阶段列出 Actor、Critic、参考策略和奖励模型实际驻留的权重、训练状态、激活、推理 KV 和工作区。以每参数 2 B 权重、2 B 梯度、4 B 主权重和 8 B Adam 矩估计为例，一份可训练的 7B 模型状态约 112 GB，分片和卸载会改变单卡数值。\n\n去掉独立 Critic 能省它自己的训练状态和激活，但同组多次生成会增加 KV 和采样压力。峰值要按阶段共存关系测。"
    },
    {
      "question": "RL 吞吐低，怎样判断慢在推理、训练还是环境？",
      "answer": "给环境步进、预处理、策略推理、奖励、更新和权重同步分别打点，先找一轮训练的最长依赖链。看各 worker 尾延迟、队列深度、有效采样步数和设备空闲区间。若 GPU 等环境，先做并行环境和数据流水。若环境等策略，再测动态组批、推理内核与拷贝。最后比较达到同一任务成功率所需的墙钟时间。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-agibot-rl-2",
  "author": "陪小周在coding",
  "role": "AI Infra（机器人强化学习）",
  "company": "智元机器人",
  "series": "zhou-agibot-rl",
  "title": "二面",
  "order": 2,
  "keywords": [
    "真机 RL",
    "Sim-to-Real",
    "数据流水",
    "训推一致性"
  ],
  "sources": [
    {
      "label": "小红书原帖 · 智元机器人多轮复盘",
      "url": "https://www.xiaohongshu.com/explore/6b2b2a70000000000a03dcb3"
    },
    {
      "label": "机器人动力学随机化",
      "url": "https://arxiv.org/abs/1710.06537"
    },
    {
      "label": "视觉域随机化",
      "url": "https://arxiv.org/abs/1703.06907"
    },
    {
      "label": "verl 训推概率校正",
      "url": "https://verl.readthedocs.io/en/latest/algo/rollout_corr.html"
    }
  ],
  "questions": [
    {
      "question": "真机 RL 的主要困难是什么？",
      "answer": "真机采集受真实时间、设备磨损、复位与安全约束，很难像模拟环境一样大量并行或随意重置。传感器噪声、动作延迟和奖励误判也会放大训练方差。可先用示范与仿真覆盖大部分探索，再在受控环境用有限真机数据校正，记录失败恢复与人工接管频率。"
    },
    {
      "question": "Sim-to-Real Gap 从哪来？怎么验证缩小了？",
      "answer": "把差距拆成观测、动力学和时序。先用真实轨迹估计相机标定、摩擦、质量、控制周期和延迟，再在可信范围内随机化纹理、光照、传感噪声与物理参数。用留出的物体、环境和初始姿态做配对评测，报告真机成功率、失败类型和控制误差。"
    },
    {
      "question": "机器人轨迹从采集到训练，数据流水线怎么设计？",
      "answer": "按 episode 保存时间戳、原始观察、实际执行动作、奖励、终止与截断标志，以及策略版本。统一时钟对齐相机、关节和命令，标记缺帧、延迟与接管。按任务或场景划分训练和验证，防止相邻片段泄漏。\n\n在线采集通过有界队列、批量写入和预取解耦生产与训练。采样端检查轨迹版本和有效长度，真实终止与时间截断要按算法决定是否对末状态 bootstrap。"
    },
    {
      "question": "真机部署和训练端的动作不一致，怎么找到第一处偏差？",
      "answer": "固定权重和一段带时间戳的观测，先离线回放。比较图像裁剪与归一化、坐标系、关节顺序、历史窗口和隐藏状态，再比网络输出分布、动作缩放、限幅和执行频率。若离线一致而实机偏离，再查传感与下发延迟、丢帧及执行器实际响应。"
    },
    {
      "question": "怎样验证提速对真实系统有价值？",
      "answer": "分开测仿真采样吞吐、学习器单步耗时和真机观测到动作的 P95/P99 延迟。固定任务集、硬件和数据预算，逐项消融，用多个随机种子报告达到相同成功率需要的环境步数和墙钟时间。真机还要看控制周期超时、接管率和失败恢复成本。"
    }
  ]
});

interviewRounds.push({
  "id": "matthewya-huawei-edge-1",
  "author": "Matthewya",
  "role": "边缘端 AI Infra",
  "company": "华为",
  "series": "matthewya-huawei-edge",
  "title": "一面",
  "order": 1,
  "keywords": [
    "MatMul",
    "Bias 融合",
    "稳定排序"
  ],
  "sources": [
    {
      "label": "小红书原帖 · 华为两轮复盘",
      "url": "https://www.xiaohongshu.com/explore/6af9c91c00000000220394e4"
    },
    {
      "label": "cuBLASLt 矩阵乘与尾处理",
      "url": "https://docs.nvidia.com/cuda/cublas/index.html"
    },
    {
      "label": "ONNX Runtime 图优化",
      "url": "https://onnxruntime.ai/docs/performance/model-optimizations/graph-optimizations.html"
    }
  ],
  "questions": [
    {
      "question": "MatMul 和 Bias Add 怎么融合？为什么能提速？",
      "answer": "对 Y=XW+b，矩阵乘完成 K 维归约后，在 epilogue 给输出的第 j 列加 bⱼ，再按输出 dtype 写回。可省一次独立 kernel 和一轮中间结果读写。若中间张量形状为 [M,N]、每元素占 w 字节，理想少搬约 2MNw 字节。\n\n切 K 产生多个部分和时，bias 只能加一次。还要核对广播轴、累加精度、舍入位置和其他消费者是否仍需要原始 MatMul 输出。"
    },
    {
      "question": "在边缘端如何判断融合是否划算？",
      "answer": "先看目标后端是否支持对应 dtype、布局、形状与 bias 广播。比较生成的执行图和实际下发的 kernel，确认有没有额外的布局转换、回退或跨设备拷贝。用代表性小 batch 和边界形状测冷启动、持续运行时延与峰值内存，对照融合前的逐元素误差。"
    },
    {
      "question": "手撕代码 · 正整数按十进制后三位升序，相同键保持输入顺序，怎么写？",
      "answer": "排序键为 x%1000，短数字等价于补前导零。准备 1000 个桶，从左到右把原数追加到对应桶，再按桶号顺序拼接，天然稳定。时间 O(n+1000)，额外空间 O(n+1000)。若用计数排序，先计算每个桶的起始位置，再从左向右写入并递增位置。",
      "example": {
        "text": "例如 1002 和 2 的键相同，所以 1002 仍排在 2 前面。",
        "code": {
          "caption": "稳定分桶的 Python 写法",
          "text": "def sort_last_three(nums):\n    buckets = [[] for _ in range(1000)]\n    for x in nums:\n        buckets[x % 1000].append(x)\n    return [x for b in buckets for x in b]\n\n# [1002, 7, 2, 1000] 得到 [1000, 1002, 2, 7]"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "matthewya-huawei-edge-2",
  "author": "Matthewya",
  "role": "边缘端 AI Infra",
  "company": "华为",
  "series": "matthewya-huawei-edge",
  "title": "二面",
  "order": 2,
  "keywords": [
    "离线图优化",
    "消融",
    "LSTM",
    "多头注意力"
  ],
  "sources": [
    {
      "label": "小红书原帖 · 华为两轮复盘",
      "url": "https://www.xiaohongshu.com/explore/6af9c91c00000000220394e4"
    },
    {
      "label": "ONNX Runtime 离线图优化",
      "url": "https://onnxruntime.ai/docs/performance/model-optimizations/graph-optimizations.html"
    },
    {
      "label": "PyTorch LSTM",
      "url": "https://docs.pytorch.org/docs/stable/generated/torch.nn.LSTM.html"
    },
    {
      "label": "Attention Is All You Need",
      "url": "https://arxiv.org/abs/1706.03762"
    }
  ],
  "questions": [
    {
      "question": "多个优化一起上线，如何通过消融说明收益来自哪里？",
      "answer": "固定模型、输入分布、设备频率、线程数和预热。既测基线逐项增加，也测完整方案逐项移除。若 A 和 B 有交互，补齐无优化、仅 A、仅 B、A+B 四组。报告时延分位数、峰值内存和精度，核对执行图和算子耗时，避免把融合与删除中间拷贝的收益算两次。"
    },
    {
      "question": "离线图优化能做什么？哪些结果要在目标设备复核？",
      "answer": "提前做常量折叠、冗余节点消除、可证明等价的算子融合和布局变换，再保存优化后的图或编译产物，减少端上初始化开销。与静态 shape、执行后端或指令集绑定的结果要按目标配置生成。对动态输入、量化边界和分支路径还要逐项回归。"
    },
    {
      "question": "LSTM 怎样保留长期信息？三个门各做什么？",
      "answer": "输入 xₜ 与上一隐藏状态 hₜ₋₁ 共同生成遗忘门 f、输入门 i、输出门 o 和候选记忆 g。前三者通常用 sigmoid，g 用 tanh。记忆更新为 cₜ=f⊙cₜ₋₁+i⊙g，输出 hₜ=o⊙tanh(cₜ)。当遗忘门接近 1、输入门接近 0，已有记忆可以沿加性路径保留较久。"
    },
    {
      "question": "手撕代码 · 多头注意力的 reshape、缩放、Mask 和拼接怎么写？",
      "answer": "把输入 [B,T,D] 投影成 Q、K、V，各拆成 [B,H,T,d]，其中 d=D/H。按每个头算 QKᵀ/√d，在最后一维做带掩码的 softmax，再乘 V。交换头和序列轴并合并为 [B,T,D]，最后过输出投影。",
      "example": {
        "text": "下例是因果自注意力，qkv 和 out_proj 是线性层。若再叠加 padding，须处理所有 key 都不可见的行。",
        "code": {
          "caption": "PyTorch 风格实现",
          "text": "def mha(x, heads, qkv, out_proj):\n    B, T, D = x.shape\n    assert D % heads == 0\n    d = D // heads\n    q, k, v = [\n        t.reshape(B, T, heads, d).transpose(1, 2)\n        for t in qkv(x).chunk(3, dim=-1)\n    ]\n    scores = (q @ k.transpose(-2, -1)) / d**0.5\n    mask = torch.ones(T, T, device=x.device,\n                      dtype=torch.bool).triu(1)\n    scores = scores.masked_fill(mask, -torch.inf)\n    attn = scores.float().softmax(-1).to(v.dtype)\n    y = (attn @ v).transpose(1, 2).reshape(B, T, D)\n    return out_proj(y)"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "miracoln-bytedance-1",
  "author": "镜子Miracoln",
  "role": "后端工程师（AI Infra）",
  "company": "字节跳动",
  "series": "miracoln-bytedance",
  "title": "一面",
  "order": 1,
  "keywords": [
    "Agent 服务",
    "多机互联",
    "MPI",
    "LRU"
  ],
  "sources": [
    {
      "label": "牛客原帖 · 字节跳动一面",
      "url": "https://www.nowcoder.com/feed/main/detail/a1ce24c561874141abe6ba18a466f982"
    },
    {
      "label": "MCP 架构说明",
      "url": "https://modelcontextprotocol.io/docs/learn/architecture"
    },
    {
      "label": "Agent Skills 规范",
      "url": "https://agentskills.io/specification"
    },
    {
      "label": "Open MPI Reduce",
      "url": "https://docs.open-mpi.org/en/main/man-openmpi/man3/MPI_Reduce.3.html"
    },
    {
      "label": "Kubernetes ConfigMap",
      "url": "https://kubernetes.io/docs/concepts/configuration/configmap/"
    },
    {
      "label": "CUDA 最佳实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "Nsight Systems 用户指南",
      "url": "https://docs.nvidia.com/nsight-systems/UserGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "在线大模型服务怎样从请求接入走到 GPU 执行？",
      "answer": "接入层处理认证、限流和超时，分词后按负载与缓存位置选副本。引擎做前缀查找、KV 分配和动态组批，先 Prefill 再逐轮 Decode，边采样边流式返回。超时、取消和异常路径都要释放缓存。训练另需反向、梯度同步和参数更新，可用独立资源池隔离。"
    },
    {
      "question": "Agent、MCP、Skill 和工具如何分工？为什么复杂业务需要调度循环？",
      "answer": "工具提供具体动作。MCP 约定应用如何发现和调用外部工具、读取资源。Skill 把一类任务的步骤、资料和约束整理成可复用说明。Agent 运行时根据目标和当前观察选动作，接收结果、更新状态、处理失败并决定是否继续。\n\n例如发布回归时，Skill 写明验收项，MCP 暴露查询构建和测试的能力，Agent 根据失败用例决定重试、回退或请人判断。比较具体产品时要按实际支持的会话、触发方式、权限和工具集来拆。"
    },
    {
      "question": "2.6T 参数的模型怎么估算卡数？单卡指标之外还要看什么？",
      "answer": "若 2.6T 指 2.6 万亿常驻参数，BF16 权重约 5.2 TB，按每元素 1 B 存储约 2.6 TB，均按十进制。加上量化元数据、KV、工作区与余量，再按每卡可用显存和实际分片估最小规模。MoE 的每 token 激活量主要影响计算，常驻容量仍取决于权重放置。\n\n机内看 NVLink、NVSwitch、PCIe 和 NUMA，跨机看网卡亲和、有效带宽、交换网络超卖和尾延迟。用真实消息量测 TP 归约、EP All-to-All 与 PP 传输，再选拓扑。"
    },
    {
      "question": "CPU、GPU 和跨机设备之间怎么传数据？哪些路径会成为瓶颈？",
      "answer": "同机 CPU 线程或进程可通过共享内存通信，跨 socket 访问还会经过一致性互联。常规独立 GPU 与主机常经 PCIe 读写，GPU 间可经 P2P、NVLink 或 NVSwitch。跨机可以使用支持 RDMA 的网络，满足条件时可直接传 GPU 显存。NCCL 在可用传输路径上组织 GPU 集合通信。\n\n检查 NUMA 绑定、锁页内存、同步小拷贝、GPU 与 NIC 的拓扑及共享上行。小消息看启动延迟，大流量看带宽是否饱和。"
    },
    {
      "question": "MPI_Reduce 很慢，怎样区分慢 rank、慢链路与算法问题？",
      "answer": "Reduce 将各 rank 的数据归约到指定根。先比较各 rank 到达 collective 前的计算时长和进入、返回时间。少数 rank 晚到会让其他 rank 在调用里等待。用等量数据和同步起点做独立微基准，再扫消息大小、rank 数与根节点。\n\n分别测单机、跨机和逐链路带宽，核对是否走共享内存、正确网卡、GPU 直连或主机中转。若时间随拓扑、根或算法显著变化，再调整进程绑定与 collective 选择。"
    },
    {
      "question": "在线 Agent 怎样做配置热更新、灰度、回滚和容灾？",
      "answer": "配置版本化，先校验再原子切换快照，让同一个任务固定在已选择的版本。先按请求或租户小流量灰度，比较错误率、尾延迟和工具成功率，越过阈值切回旧版本。跨副本保存必要的任务状态，带副作用操作用幂等键，避免重试产生重复动作。\n\n多副本跨故障域部署，健康检查加超时与熔断。日志异步批量发送，用有界队列和降级策略隔离日志后端故障。"
    },
    {
      "question": "如何把服务端请求延迟追到具体 GPU 算子？",
      "answer": "用请求 ID 串起接入、队列、调度和执行事件，先按长度与负载拆分尾延迟。看时间线上的 CPU 发射、GPU 空洞、同步和跨卡等待，再对代表性热点取指令吞吐、访存和资源指标。用独立 microbenchmark 验证改变，然后在原始请求分布下复测。"
    },
    {
      "question": "手撕代码 · 带过期时间的 LRU 缓存怎样实现？",
      "answer": "哈希表保存 key 到链表节点的映射，双向链表按最近访问顺序排列。get 先判断过期，过期就同步移除并返回未命中，否则移到表头。put 更新值和过期时间后也移到头部，超容量时先清过期项，再淘汰表尾。\n\n每项 TTL 不同且希望主动清理时，加一个按截止时间排序的最小堆，记录 key 和版本。弹出时只删除版本仍匹配的节点，防止旧定时事件误删新值。查找和移链 O(1)，入堆与每次弹出 O(log n)，n 是堆中记录数。要限制失效记录的积累。"
    }
  ]
});

interviewRounds.push({
  "id": "miracoln-aliyun-1",
  "author": "镜子Miracoln",
  "role": "阿里云 · 推理性能优化",
  "company": "阿里巴巴",
  "series": "miracoln-aliyun",
  "title": "一面",
  "order": 1,
  "keywords": [
    "推理算子",
    "HIP 移植",
    "FlashAttention",
    "二分查找"
  ],
  "sources": [
    {
      "label": "牛客原帖 · 阿里云一面",
      "url": "https://www.nowcoder.com/feed/main/detail/40f786c658f44730876703db3b1504ac"
    },
    {
      "label": "HIP 与运行时接口",
      "url": "https://rocm.docs.amd.com/projects/HIP/en/docs-7.1.1/what_is_hip.html"
    },
    {
      "label": "HIP 官方移植指南",
      "url": "https://rocm.docs.amd.com/projects/HIP/en/latest/how-to/hip_porting_guide.html"
    },
    {
      "label": "FlashAttention 论文",
      "url": "https://arxiv.org/abs/2205.14135"
    },
    {
      "label": "Nsight Compute 性能分析",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    }
  ],
  "questions": [
    {
      "question": "算子处于推理优化的哪一层？先优化哪个？",
      "answer": "上层请求分布和调度决定 batch 与序列长度，图优化选择融合与布局，后端把算子映射到具体 kernel。先按实际 shape、调用频次和关键路径耗时排序。Prefill 常看矩阵乘与长序列 Attention，Decode 常看权重和 KV 读取、小批量矩阵乘、采样及跨卡同步。"
    },
    {
      "question": "HIP 是什么？CUDA 算子迁到海光 DCU，为什么只改 API 还不够？",
      "answer": "HIP 全称 Heterogeneous-computing Interface for Portability，提供 C++ 运行时接口和 kernel 编程模型。DCU 是加速硬件，实际编译和库支持要以目标设备工具链为准。可移植的源码仍需为目标架构编译。\n\n重点检查写死的 warp 宽度、shuffle 与 ballot 掩码、共享内存布局、矩阵指令、原子语义和依赖库。内联 PTX、架构专用的 MMA 和预编译 CUDA 二进制需要替代路径。先验证尾块和非连续输入，再按目标设备重做 tile 与并发调优。"
    },
    {
      "question": "FlashAttention 如何避免把完整注意力矩阵写入显存？",
      "answer": "把 Q、K、V 分块，计算当前 Q 块与一个 KV 块的分数，在片上维护每行最大值、指数和与加权输出。最大值改变时同步重标定旧的分母和输出，再加入新块，最后归一化。这样减少中间矩阵的显存读写，标准稠密 Attention 的乘加量仍随长度平方增长。"
    },
    {
      "question": "怎样用 AI Coding 提高算子研发效率，同时验证结果？",
      "answer": "把设备、接口、shape、容差、瓶颈证据和禁止改变的行为写清楚，让 AI 先给可验证假设和最小改动。独立准备精度参考与隐藏边界用例，检查越界、同步、编译和架构回退。按相同条件看快慢路径和整模延迟，防止只优化了某个样例。"
    },
    {
      "question": "手撕代码 · 数组中其余元素都两两相邻成对，怎么找到唯一落单元素的下标？",
      "answer": "假设每个不同的值恰好出现两次并相邻，只有一个数只出现一次。落单点前面每对从偶数下标开始，后面从奇数下标开始。把二分中点向下对齐为偶数，若 a[mid]==a[mid+1]，答案在这一对之后，否则在左侧或 mid 本身。时间 O(log n)，额外空间 O(1)。",
      "example": {
        "text": "数组长度为正奇数，返回从 0 开始的下标。该判定只依赖相邻配对的奇偶规律。",
        "code": {
          "caption": "二分落单下标",
          "text": "def single_index(a):\n    lo, hi = 0, len(a) - 1\n    while lo < hi:\n        mid = ((lo + hi) // 2) & ~1\n        if a[mid] == a[mid + 1]:\n            lo = mid + 2\n        else:\n            hi = mid\n    return lo"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "miracoln-moore-1",
  "author": "镜子Miracoln",
  "role": "AI 算子库及高性能计算工程师",
  "company": "摩尔线程",
  "series": "miracoln-moore",
  "title": "一面",
  "order": 1,
  "keywords": [
    "AVX-512",
    "寄存器分块",
    "GEMM",
    "GPU 手撕"
  ],
  "sources": [
    {
      "label": "牛客原帖 · 摩尔线程一面",
      "url": "https://api-cdn.nowcoder.com/feed/main/detail/8f03623a522e4c75a6391f9d3f721c7f?sourceSSR=users"
    },
    {
      "label": "Intel Intrinsics Guide",
      "url": "https://www.intel.com/content/www/us/en/docs/intrinsics-guide/index.html"
    },
    {
      "label": "CUTLASS 高效 GEMM 设计",
      "url": "https://github.com/NVIDIA/cutlass/blob/main/media/docs/cpp/efficient_gemm.md"
    },
    {
      "label": "CUDA Binary Utilities",
      "url": "https://docs.nvidia.com/cuda/cuda-binary-utilities/"
    },
    {
      "label": "Nsight Compute 性能分析",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    },
    {
      "label": "HIP 移植指南",
      "url": "https://rocm.docs.amd.com/projects/HIP/en/latest/how-to/hip_porting_guide.html"
    }
  ],
  "questions": [
    {
      "question": "AVX-512 从 FP64 改到 FP32、FP16 或 FP8，寄存器分块怎么选？",
      "answer": "512 位寄存器能装 8 个 FP64 或 16 个 FP32。更窄格式能容纳更多元素，但实际吞吐取决于目标 CPU 是否提供相应指令、是否需要转换以及累加精度。先按累加器宽度和可用寄存器数选输出微块，再给 A/B、地址和临时量留空间。用多条独立累加链隐藏 FMA 延迟，检查是否出现 spill。"
    },
    {
      "question": "GEMM 为什么让输出微块常驻寄存器？多核最后要不要归约？",
      "answer": "让 C 的微块在多轮 K 迭代中留在寄存器，可以持续累加并在结束后一次写回。若按 M/N 切，每核负责互不相交的 C 区域，无需跨核求和。若按 K 切，各核得到同一输出的不同部分和，需要归约。\n\n单核独占一小块可行，但还要考虑 A/B 打包复用、核数是否吃满、缓存容量和相邻写入导致的伪共享。"
    },
    {
      "question": "GPU GEMM 常见的优化顺序是什么？",
      "answer": "先让全局读写合并且对齐，再按 CTA、warp 和指令粒度分块。A、B 搬进 Shared Memory 后复用，用合适的布局减少 bank conflict，寄存器或 TMEM 保存累加器。用多级缓冲重叠搬运与计算，在 epilogue 融合必要的偏置或类型转换。小矩阵额外看尾波，必要时比较 Split-K 的收益与归约成本。"
    },
    {
      "question": "怎样确认向量化访存生成了目标指令？CUDA 和 HIP 核对哪些资源？",
      "answer": "CUDA 可用 cuobjdump 查 SASS 和资源用量，结合 ptxas 报告看寄存器与 spill。HIP 则检查目标代码对象的反汇编和元数据，关注 VGPR、SGPR、LDS 与 scratch。再用 profiler 对照实际事务数、带宽和驻留率。只看到向量类型还不足以证明全局读写都已合并。"
    },
    {
      "question": "手撕 GPU Kernel · 二维均值滤波怎样实现？",
      "answer": "先约定边界是补零还是只对有效像素求平均。每线程负责一个输出像素，CTA 协作把输入 tile 和半径 r 的 halo 读到 Shared Memory，越界按约定处理。所有线程同步后累加 (2r+1)² 窗口，再按正确分母写回。大窗口的方框滤波可拆成水平、垂直两次一维求和，用中间结果流量换更少的重复计算。"
    },
    {
      "question": "手撕 GPU Kernel · 如何并行求 Top-K？",
      "answer": "K 很小时，每个线程扫描一段输入并维护局部前 K 个值及原始下标。warp 内用 shuffle 或共享内存分层合并候选，逐级归约到 block，最后用另一个 kernel 合并各块前 K。任何在局部排在 K 名之后的元素，全局也已有至少 K 个元素优于它。提前定义同分时按下标打破平局，K 较大时再比较分桶或基数选择。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-xring-inference-2",
  "company": "小米玄戒",
  "author": "陪小周在coding",
  "role": "端侧推理框架",
  "series": "zhou-xring-inference",
  "title": "二面",
  "order": 2,
  "keywords": [
    "RL 权重同步",
    "量化",
    "KV Cache"
  ],
  "sources": [
    {
      "label": "原帖 · 小米玄戒",
      "url": "https://www.xiaohongshu.com/explore/6b29d703000000001203e2cd"
    },
    {
      "label": "verl 异步训练",
      "url": "https://verl.readthedocs.io/en/latest/advance/fully_async.html"
    },
    {
      "label": "verl 训推分布校正",
      "url": "https://github.com/verl-project/verl/blob/main/docs/algo/rollout_corr.md"
    },
    {
      "label": "AWQ",
      "url": "https://arxiv.org/abs/2306.00978"
    },
    {
      "label": "GPTQ",
      "url": "https://arxiv.org/abs/2210.17323"
    },
    {
      "label": "KIVI",
      "url": "https://arxiv.org/abs/2402.02750"
    }
  ],
  "questions": [
    {
      "question": "RL 训练后如何把参数同步给 Rollout？整模型直接广播会卡在哪？",
      "answer": "先看两端的分片方式。训练端参数可能被 FSDP 或 TP 分片，Rollout 引擎又按自己的 TP 布局持有权重。先聚出整模再广播会抬高峰值显存，接收方还得重排和丢弃用不到的分片。\n\n可以按目标布局做分片映射，分桶打包，边搬运下一桶边装载当前桶。每次发布带版本号，等所有分片就绪再统一切换。若带宽仍是瓶颈，比较降低同步频率、只传可训练的 adapter 和压缩传输对策略新鲜度、精度及步时的影响。"
    },
    {
      "question": "如何判断训推不一致来自权重版本，还是计算和采样路径？",
      "answer": "固定权重版本，用同一段已生成 token 做 teacher forcing，逐 token 对比训练与 Rollout 端的 log-prob。先核对分词、模板、位置、mask 和采样变换，再查量化、归约次序和 MoE 路由。若同版本已对齐，再按版本滞后分桶看 ratio 和 KL，判断异步采样的影响。"
    },
    {
      "question": "端侧选 AWQ、GPTQ 时怎么判断？INT8 与 FP8 的硬件差异是什么？",
      "answer": "AWQ 根据激活显著性做通道缩放，GPTQ 用校准输入的二阶信息补偿逐列量化误差。先确认芯片对打包格式、分组和反量化融合的支持，再比较相同评测集上的精度与真实首包、逐 token 延迟。\n\nINT8 同一 scale 下格点等距，FP8 靠指数扩大动态范围，较大的值间隔也更大。芯片的原生乘加指令、累加类型和转换开销决定实际吞吐。只支持 INT8 的设备上，软件转换 FP8 可能吞掉收益。"
    },
    {
      "question": "KV Cache 太大时，量化、稀疏和线性注意力分别改变什么？",
      "answer": "KV 量化降低每个缓存元素的字节数，额外代价是 scale 和反量化。稀疏 Attention 减少每步读取与计算的位置，只有配合淘汰或压缩才会同步减少常驻缓存。线性注意力以递推状态汇总历史，状态大小可与长度解耦，混合模型里的全注意力层仍要保留 KV。后两类方案要看原模型结构和精度要求。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-jd-engine-1",
  "company": "京东",
  "author": "陪小周在coding",
  "role": "推理框架",
  "series": "zhou-jd-engine",
  "title": "一面",
  "order": 1,
  "keywords": [
    "5D 并行",
    "Attention",
    "显存估算"
  ],
  "sources": [
    {
      "label": "原帖 · 京东",
      "url": "https://www.xiaohongshu.com/explore/6b192b92000000002a005263"
    },
    {
      "label": "Megatron 并行策略",
      "url": "https://docs.nvidia.com/megatron-core/developer-guide/latest/user-guide/parallelism-guide.html"
    },
    {
      "label": "GQA",
      "url": "https://arxiv.org/abs/2305.13245"
    },
    {
      "label": "DeepSeek-V3 技术报告",
      "url": "https://arxiv.org/abs/2412.19437"
    }
  ],
  "questions": [
    {
      "question": "训练里的 5D 并行分别把哪些工作分到不同卡上？",
      "answer": "按常见的 DP、TP、PP、CP、EP 口径，DP 分样本并同步梯度，TP 切层内矩阵并对部分结果做集合通信，PP 切层并传激活，CP 切序列并交换注意力所需的信息，EP 切专家并按路由派发和回收 token。\n\n先让权重、优化器状态和激活放得下，再看拓扑。高频 TP 通信优先放在高速互连域内，结合 PP 气泡、CP 的 KV 通信和 EP 负载倾斜决定组合。部分框架的 EP 复用了 DP 维度，算总卡数要按实际进程组。"
    },
    {
      "question": "MHA、GQA、MQA 和 MLA 的 KV 形状怎么写？",
      "answer": "忽略分页和分片，单层常见的 K、V 逻辑形状都是 [B, T, Hkv, D]。MHA 的 Hkv 等于 Q 头数，GQA 由一组 Q 头共享一套 KV，MQA 的 Hkv=1。K、V 等宽时，单层共 2×B×T×Hkv×D 个元素。\n\nMLA 的吸收式路径缓存低秩潜向量和解耦的位置键。按每个 token 缓存一份的布局，单层元素数约为 B×T×(潜向量维度+位置键维度)。实际每卡还要考虑头复制、分片和块尾空位。"
    },
    {
      "question": "线性注意力和稀疏注意力各自怎么降低长上下文开销？",
      "answer": "线性注意力把历史压进可递推状态，新 token 更新状态后读取结果。稀疏注意力选择窗口、块或候选位置，对选中的历史执行注意力。前者看状态大小和跨块传递成本，后者看索引开销、选中率和读 KV 时的访存局部性。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-thead-operators",
  "company": "平头哥",
  "author": "陪小周在coding",
  "role": "算子开发",
  "series": "zhou-thead-operators",
  "title": "一、二面 · 重复题合并",
  "keywords": [
    "通信分析",
    "Warp 负载",
    "算子融合"
  ],
  "sources": [
    {
      "label": "原帖 · 两轮问题相同",
      "url": "https://www.xiaohongshu.com/explore/6b248ed6000000000b03b3e2"
    },
    {
      "label": "Nsight Systems",
      "url": "https://docs.nvidia.com/nsight-systems/UserGuide/index.html"
    },
    {
      "label": "CUDA 性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/"
    }
  ],
  "questions": [
    {
      "question": "通信算子慢，如何区分等待其他卡和实际传输慢？",
      "answer": "在 Nsight Systems 对齐多卡时间线，找出各 rank 进入同一次 collective 的时间差，沿依赖回看是否被前序 kernel 或 CPU 提交拖住。再用相同拓扑、消息大小、dtype 和并发跑通信基准。若独立传输正常，就继续看计算与通信同跑时的 SM 和带宽竞争。"
    },
    {
      "question": "Warp 工作量不均时，为什么多发一些任务可能有用？",
      "answer": "将工作切成更多可独立调度的小块，空闲 SM 可以接着领取任务，减轻最后几个大块造成的拖尾。若同一 warp 内大量 lane 走不同分支，则优先做分桶、压实或重排，让相近工作量的元素一起执行。用实际活跃线程、分支效率和总用时判断收益。"
    },
    {
      "question": "什么时候该做融合？怎样看 Shared Memory 的 bank conflict？",
      "answer": "若相邻 kernel 存在数据依赖且反复写回、读入同一中间结果，融合能省 launch 和 HBM 流量。去掉一次 N 元素的中间张量写回再读取，理论上少约 2N×元素字节数的流量。还要检查寄存器、共享内存和同步开销是否上升。\n\n在常见 32-bank、每 bank 4 字节的布局下，可按 (地址/4) 向下取整再模 32 看 bank。一次事务内访问同 bank 的不同字会拆分服务，共读同一字可广播。转置常用补一列或 swizzle 改善。"
    }
  ]
});

interviewRounds.push({
  "id": "xian-tencent-games-training-1",
  "author": "小弦不闲",
  "company": "腾讯游戏",
  "role": "训练框架",
  "series": "xian-tencent-games-training",
  "title": "一面",
  "order": 1,
  "keywords": [
    "MFU",
    "ZeRO",
    "DataLoader",
    "GQA"
  ],
  "sources": [
    {
      "label": "原帖 · 腾讯游戏训练框架一面",
      "url": "https://www.xiaohongshu.com/explore/6a6efa530000000028005c8c"
    },
    {
      "label": "PaLM 的 MFU 口径",
      "url": "https://arxiv.org/abs/2204.02311"
    },
    {
      "label": "ZeRO 论文",
      "url": "https://arxiv.org/abs/1910.02054"
    },
    {
      "label": "PyTorch DataLoader 源码",
      "url": "https://github.com/pytorch/pytorch/blob/main/torch/utils/data/dataloader.py"
    },
    {
      "label": "固定页与异步拷贝",
      "url": "https://docs.pytorch.org/tutorials/intermediate/pinmem_nonblock.html"
    },
    {
      "label": "GQA 论文",
      "url": "https://arxiv.org/abs/2305.13245"
    },
    {
      "label": "PyTorch SDPA 接口",
      "url": "https://docs.pytorch.org/docs/main/generated/torch.nn.functional.scaled_dot_product_attention.html"
    }
  ],
  "questions": [
    {
      "question": "训练的 MFU 怎么算？如何避免高估？",
      "answer": "MFU≈每秒有效训练 token 数×模型每 token 理论前反向 FLOPs÷集群对应精度的峰值 FLOPs/s。以稠密 Transformer 为例，参数相关的矩阵乘可粗估为每 token 约 6N FLOPs，长上下文要另计注意力的序列相关项。MoE 要按实际激活的计算量估算。\\n\\n分子使用全局有效 token，TP/PP 各卡看到同一数据时只计一次。用稳定步骤的端到端时间，明确是否含数据等待和通信。重计算增加了硬件实际工作量，通常不计入模型所需的有效 FLOPs。"
    },
    {
      "question": "DDP 和 ZeRO 在训练时怎样同步梯度，又各存哪些状态？",
      "answer": "DDP 每卡完整持有参数、梯度和优化器状态，反向中按就绪顺序分桶 All-Reduce，所有副本做一致的更新。ZeRO-1 切优化器状态，ZeRO-2 进一步切梯度，ZeRO-3 再切参数。\\n\\n全分片时通常在计算前 All-Gather 当前参数组，反向后 Reduce-Scatter 梯度，让持有该分片的 rank 完成更新。估算峰值时还要算展开的参数、预取桶、激活和临时工作区。"
    },
    {
      "question": "pin_memory=True 后，一批数据具体经过哪些线程、进程和队列？",
      "answer": "以多进程、按索引读取的数据集和 CUDA 为例，主进程把采样索引发到各 worker 的 index_queue。worker 进程读取、解码和 collate，将 CPU batch 放入 worker_result_queue。主进程内的 pin-memory 线程取出 batch，把普通 CPU Tensor 拷入固定页缓冲区，交给 data_queue，迭代器再返回给训练线程。\\n\\n训练端通常调用 .to(device, non_blocking=True) 发起 H2D。num_workers=0 时，取样与固定页步骤通常在主线程同步完成。自定义 batch 要让固定页逻辑能遍历到其中的 Tensor。"
    },
    {
      "question": "为什么固定页有利于 H2D？怎样让拷贝真正和计算重叠？",
      "answer": "固定页内存的物理页在传输期间保持驻留，便于 DMA 直接读取。普通可分页内存可能需要驱动先暂存到固定页缓冲。逐批手动 pin 也要付出额外 CPU 拷贝。\\n\\n可在独立 copy stream 上预取下一批，同时计算当前批。用 event 控制消费和复用时机，异步传输完成前保护源数据。限住预取深度，跟踪主机内存、等待时间和 GPU 空隙。"
    },
    {
      "question": "TP 和 PP 的分工、通信与组合原则是什么？",
      "answer": "TP 将同一层的矩阵或注意力头切给多卡，单层中有频繁的归约。PP 将连续层放到不同 stage，前向传激活、反向传梯度，多个 micro-batch 交错执行。\\n\\n优先让频繁的 TP 通信走高速互联，用 PP 跨更慢的链路时要评估 stage 耗时不均与填充排空。固定全局 batch 后，再比较不同并行组合的峰值显存和整步时间。"
    },
    {
      "question": "MHA、GQA、MQA 差在哪里？手写 GQA 怎么处理头映射和因果掩码？",
      "answer": "设 Q 头数 H，KV 头数 G。MHA 取 G=H，MQA 取 G=1，GQA 让一组 Q 头共用一套 KV。头维和精度相同时，未复制的 KV 缓存约为 MHA 的 G/H。Q 头总数和每个头要做的注意力计算仍然保留。\\n\\n若每组有 R=H/G 个连续 Q 头，可把 Q reshape 成 [B,G,R,T,D]。K/V 沿组内头维广播。对带历史缓存的因果 Attention，当前块的第 i 行应看到历史和块内 0…i。下面假设各样本等长、K/V 已包含当前块、没有额外 padding。",
      "example": {
        "text": "例如 H=32、G=8 时，每 4 个 Q 头共享一个 KV 头。实际部署可用融合 kernel 省去显式分数矩阵。",
        "code": {
          "caption": "PyTorch 示例，Q 为 [B,H,T,D]，K/V 为 [B,G,S,D]",
          "text": "def gqa(q, k, v):\n    B, H, T, D = q.shape\n    G, S = k.size(1), k.size(2)\n    assert H % G == 0 and S >= T\n    q = q.reshape(B, G, H // G, T, D)\n    scores = (q @ k.unsqueeze(2).transpose(-1, -2)) / D**0.5\n    rows = torch.arange(T, device=q.device) + S - T\n    cols = torch.arange(S, device=q.device)\n    mask = cols[None, :] > rows[:, None]\n    prob = scores.float().masked_fill(mask, -torch.inf).softmax(-1)\n    out = prob.to(v.dtype) @ v.unsqueeze(2)\n    return out.reshape(B, H, T, D)"
        }
      }
    }
  ]
});

interviewRounds.push({
  "id": "xian-momenta-training-1",
  "author": "小弦不闲",
  "company": "Momenta",
  "role": "训练优化",
  "series": "xian-momenta-training",
  "title": "一面",
  "order": 1,
  "keywords": [
    "LRU",
    "数据结构"
  ],
  "sources": [
    {
      "label": "原帖 · Momenta 一、二面",
      "url": "https://www.xiaohongshu.com/explore/6a6db7720000000025013389"
    }
  ],
  "questions": [
    {
      "question": "手撕 LRU Cache，怎样让 get、put 都是均摊 O(1)？",
      "answer": "哈希表从 key 找双向链表节点，链表从头到尾按最近访问排序。get 命中就摘下并移动到头部。put 已有 key 时更新并前移，新增则插到头部，超容量时删除尾节点并同步清理哈希表。\\n\\n用头尾哨兵统一空表和单节点操作。节点保存 key，便于淘汰时从表中删除。容量为 0 时写入直接返回，重复更新不能增加长度。空间 O(容量)。"
    }
  ]
});

interviewRounds.push({
  "id": "xian-momenta-training-2",
  "author": "小弦不闲",
  "company": "Momenta",
  "role": "训练优化",
  "series": "xian-momenta-training",
  "title": "二面",
  "order": 2,
  "keywords": [
    "多模态",
    "ZeRO-3",
    "梯度累积",
    "DeepEP"
  ],
  "sources": [
    {
      "label": "原帖 · Momenta 一、二面",
      "url": "https://www.xiaohongshu.com/explore/6a6db7720000000025013389"
    },
    {
      "label": "ZeRO 论文与通信量分析",
      "url": "https://arxiv.org/abs/1910.02054"
    },
    {
      "label": "DeepSpeed 梯度累积与合并归约",
      "url": "https://deepspeed.readthedocs.io/en/latest/training.html"
    },
    {
      "label": "PyTorch FSDP2 生命周期",
      "url": "https://docs.pytorch.org/docs/main/distributed/fsdp.fully_shard.html"
    },
    {
      "label": "DeepEP 通信实现",
      "url": "https://github.com/deepseek-ai/DeepEP"
    },
    {
      "label": "PyTorch 分布式 Flight Recorder",
      "url": "https://docs.pytorch.org/tutorials/unstable/flight_recorder_tutorial.html"
    }
  ],
  "questions": [
    {
      "question": "多模态训练冻结 Encoder 后，哪些通信会消失，哪些还在？",
      "answer": "冻结参数后，这部分权重的梯度同步和优化器更新可以省掉。若 Encoder 跨卡做 TP，前向层内通信还在。若权重由 ZeRO-3/FSDP 分片，前向通常仍需收集参数。跨 stage 传给下游的特征也需要搬运。\\n\\n若 Encoder 输入侧也无需梯度，可在无梯度模式下执行，避免保存它的反向激活。若上游仍有要训练的模块，梯度可能需要穿过冻结层。固定输入处理和冻结版本时，还可以评估离线缓存特征。"
    },
    {
      "question": "为什么选 ZeRO-3 而非 ZeRO-1？如何从显存和带宽判断？",
      "answer": "ZeRO-1 分摊优化器状态，但每卡仍要留完整权重与梯度。二者加激活超过显存时，可以用 ZeRO-3 继续分摊参数和梯度。代价是每个参数组计算前的 All-Gather，以及预取、暂存与额外同步。\\n\\n用真实通信 dtype 估字节数，除以对应消息大小和拓扑下的有效带宽，再看多少能被计算覆盖。若 ZeRO-1 已放得下，且小 micro-batch 遮不住多次参数收集，就要对比整步时间再选。"
    },
    {
      "question": "固定 Global Batch、累积 8 次，ZeRO-3 与 ZeRO-1 每次更新各通信多少？",
      "answer": "按一次 optimizer step、单卡 Ring 发送量算。设 p 为 DP 组大小，f=(p−1)/p，P、G 分别为全模型一次参数和梯度通信的字节数。假设 ZeRO-1 在累积末尾做一次梯度 Reduce-Scatter，再 All-Gather 更新后的参数，合计 f(G+P)。\\n\\n假设 ZeRO-3 每个 micro-batch 的前向后立即重分片，反向前重新取参数，每次反向都做梯度 Reduce-Scatter。8 次就是 16fP+8fG。若 P=G，在这组假设下，参数收集量为 ZeRO-1 的 16 倍，总发送量为 12 倍。\\n\\n若 ZeRO-3 只在累积结束时归约一次梯度，改成 16fP+fG。参数常驻、冻结模块、重算及不同梯度通信路径也会改变次数。实际取证按 trace 累加每类 collective 的字节数和暴露时间。"
    },
    {
      "question": "梯度累积怎样保持有效 batch 和数值口径？",
      "answer": "等长等权样本时，全局 batch=每卡 micro-batch×DP 大小×累积次数。每次反向按约定缩放 loss，等累积结束后统一做梯度裁剪和参数更新。框架已经代除累积次数时避免重复缩放。\\n\\n变长文本要按全局有效 token 总数归一化，并考虑 DP 在梯度同步时求和还是取均值。可用 FP32 累加减小舍入误差。Dropout、批内统计和浮点累加顺序可能使大批一次前向与分批累积存在差异。"
    },
    {
      "question": "MoE 的 FC 计算怎么和 DeepEP 通信重叠？如何验证收益？",
      "answer": "先按路由整理 token 并发起 dispatch，在等待期间执行独立的共享专家或另一 micro-batch 的计算。数据就绪后按本地专家分组做 FC1、激活和 FC2，再 combine 回原始 token。对有依赖的步骤用事件明确等待，同时保护临时缓冲区的生命周期。\\n\\n对比相同路由与 token 数下的暴露通信时间、最慢 rank、每专家负载、Grouped GEMM 利用率和整步时间。通信 kernel 还会竞争 SM 与带宽，时间线上有重叠并不保证整步更短。"
    },
    {
      "question": "多卡训练出现 OOM 或通信超时，如何判断初始故障？",
      "answer": "按时间戳、step 与 rank 找第一条异常，先核查某个进程是否在 All-Gather 展开参数、反向临时缓冲或数据处理时 OOM。一个 rank 提前退出，其他 rank 可能只报 collective 超时。\\n\\n比较各 rank 的显存峰值、最后一次提交与完成的 collective 序号、shape 和调用栈。若某个 rank 未提交，向前查数据与计算。若全部提交仍不完成，再查 GPU 错误、拓扑、链路和通信库日志。"
    }
  ]
});

interviewRounds.push({
  "id": "xian-byte-rec-training-1",
  "author": "小弦不闲",
  "company": "字节跳动",
  "role": "抖音推荐训练 Infra（社招）",
  "series": "xian-byte-rec-training",
  "title": "一面",
  "order": 1,
  "keywords": [
    "Grouped GEMM",
    "集合通信",
    "OOM",
    "LRU"
  ],
  "sources": [
    {
      "label": "原帖 · 抖音推荐训练一面",
      "url": "https://www.xiaohongshu.com/explore/6a6c27310000000025017b9a"
    },
    {
      "label": "CUTLASS Grouped GEMM 调度",
      "url": "https://docs.nvidia.com/cutlass/latest/media/docs/cpp/grouped_scheduler.html"
    },
    {
      "label": "Megatron MoE",
      "url": "https://docs.nvidia.com/megatron-core/developer-guide/latest/user-guide/features/moe.html"
    },
    {
      "label": "NCCL 双二叉树",
      "url": "https://developer.nvidia.com/blog/massively-scale-deep-learning-training-nccl-2-4/"
    },
    {
      "label": "PyTorch DataLoader",
      "url": "https://github.com/pytorch/pytorch/blob/main/torch/utils/data/dataloader.py"
    },
    {
      "label": "PyTorch NCCL Flight Recorder",
      "url": "https://docs.pytorch.org/tutorials/unstable/flight_recorder_tutorial.html"
    }
  ],
  "questions": [
    {
      "question": "MoE 的 FC 层融合前后有哪些差异？Grouped GEMM 伪代码怎么写？",
      "answer": "朴素写法按专家逐个启动 GEMM，token 数不均时会产生大量小调用。先按专家把 token 排成连续区间，用每个专家的偏移和长度描述不同的 M 维，再让一组 CTA 在同一次分组调用里处理多个专家的矩阵块。\\n\\n还可把 gate 与 up 的输出投影拼接，减少一次输入读取，再让激活乘法进入合适的 epilogue。FC2 依赖激活结果，通常仍有独立计算阶段。收益要扣除打包、解包、对齐 padding 和路由不均衡。",
      "example": {
        "text": "下面按本地专家计算。top-k 路由会让同一个 token 对应多条专家路径，回收时按路由权重累加。",
        "code": {
          "caption": "MoE 前向伪代码",
          "text": "ids, weights = route_topk(x)\npacked, offsets, restore = dispatch_and_pack(x, ids)\n# 专家 e 对应 packed[offsets[e] : offsets[e+1]]\ngate_up = grouped_gemm(packed, W_gate_up, offsets)\ngate, up = split_last_dim(gate_up)\nhidden = silu(gate) * up\nexpert_out = grouped_gemm(hidden, W_down, offsets)\ny = combine_and_weighted_sum(expert_out, restore, weights)"
        }
      }
    },
    {
      "question": "Tree 和 Ring All-Reduce 的字节数、时延和适用场景有什么区别？",
      "answer": "设 p 个 rank、张量 S 字节，按逻辑点对点发送量计。Ring 做 Reduce-Scatter 和 All-Gather，约 2(p−1) 步，每卡发送 2(p−1)S/p。平衡树按层归约和广播，关键路径的层数为 O(log p)。单树每条边上行、下行各传 S，全组发送量也为 2(p−1)S，但分支节点负担更重。\\n\\n大消息常看 Ring 的均衡带宽，小消息或较大规模常看 Tree 的启动时延。NCCL 的互补双树把数据分给两棵树以分摊节点负担，实际要结合拓扑和消息尺寸测。"
    },
    {
      "question": "DataLoader OOM 和 All-Gather OOM 的根因及处理方式分别是什么？",
      "answer": "DataLoader 先看出错的是主机内存、容器内存上限、共享内存还是 GPU。粗估每个训练进程的在途 batch 数约为 worker 数×预取因子，还要计解码临时对象、数据集副本和固定页缓冲。可减少 worker 与预取，避免向子进程复制大对象。\\n\\nAll-Gather 触发的 GPU OOM 常见于分片参数被暂时展开，同时有下一组预取、激活或梯度在场。抓峰值分配栈，调参数组大小和预取深度，必要时使用重分片或激活重算。"
    },
    {
      "question": "Pinned Memory 有什么代价？它如何间接造成分布式训练 Hang？",
      "answer": "固定页内存支持高效 DMA，但会占用不可随意换出的主机内存。进程数和预取深度很大时，某个 rank 可能卡在分配、数据加载或 H2D，甚至被系统终止。其余 rank 在 collective 等待，表现为通信超时。\\n\\n先查主机内存、容器 OOM 记录、worker 存活与队列等待。再对齐 Flight Recorder 的 collective 顺序和各 rank 到达时间，区分数据供给停滞与真正的通信异常。"
    },
    {
      "question": "手写 LRU Cache，如何在哈希表和链表之间维持一致性？",
      "answer": "哈希表保存 key→节点，双向链表维护访问顺序。命中或覆盖更新时，先把节点从原位置摘下，再移到表头。新增时同时写表和链，超容量就通过尾节点保存的 key 删除对应哈希项。\\n\\n用头尾哨兵处理边界，检查容量为 0、重复 put、淘汰后访问和命中后顺序变更。get 与 put 均摊 O(1)，空间 O(容量)。"
    }
  ]
});

interviewRounds.push({
  "id": "xian-byte-chip-training-1",
  "author": "小弦不闲",
  "company": "字节跳动",
  "role": "芯片部门 · 训练 Infra",
  "series": "xian-byte-chip-training",
  "title": "一面",
  "order": 1,
  "keywords": [
    "扩展效率",
    "RDMA",
    "FSDP",
    "MoE"
  ],
  "sources": [
    {
      "label": "原帖 · 字节芯片部门一面",
      "url": "https://www.xiaohongshu.com/explore/6a6b6aee0000000005022bc0"
    },
    {
      "label": "PyTorch 张量视图",
      "url": "https://docs.pytorch.org/docs/main/tensor_view.html"
    },
    {
      "label": "PyTorch FSDP2",
      "url": "https://docs.pytorch.org/docs/main/distributed/fsdp.fully_shard.html"
    },
    {
      "label": "NCCL GPU 拓扑诊断",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/troubleshooting/gpu_troubleshooting.html"
    },
    {
      "label": "NCCL Tests",
      "url": "https://github.com/NVIDIA/nccl-tests/blob/master/doc/PERFORMANCE.md"
    },
    {
      "label": "DeepEP",
      "url": "https://github.com/deepseek-ai/DeepEP"
    }
  ],
  "questions": [
    {
      "question": "训练扩展效率怎么定义？单卡算子融合后，为什么多卡线性度反而可能下降？",
      "answer": "基准为 p₀ 张卡，训练吞吐为 X₀，扩到 p 张后吞吐 X，效率是 (X/X₀)/(p/p₀)。强扩展固定全局工作量，弱扩展固定单卡负载。两种口径要分开。\\n\\n例如 1 卡从 100 提到 150 tokens/s，4 卡从 360 提到 480。四卡绝对吞吐改善，但效率从 90% 降到 80%。可能是融合压缩了计算时间，原本被计算隐藏的通信暴露出来。看各卡关键路径、同步等待和重叠比例验证。"
    },
    {
      "question": "融合算子如何验证精度，怎么区分浮点重排和实现错误？",
      "answer": "先固定输入、参数、随机状态、dtype、累加精度和允许的数学近似。用未融合或高精度实现做对照，分别比较前向、输入梯度和权重梯度，覆盖奇数尺寸、非连续布局、空专家与极端值。\\n\\n同一确定性路径重复跑看位模式。比较不同归约次序时查绝对和相对误差、异常位置和溢出，再验证多步训练。若误差集中在分块尾部、固定 rank 或某个专家，优先核对掩码和索引。"
    },
    {
      "question": "用 P2P 把 All-Gather 拆成流水线，怎么发、怎么收、何时计算？",
      "answer": "将 p 张卡排成环，初始每卡持有一个分片。第 0 步把本地分片发给下一卡，收上一卡的分片，后续转发刚收到的分片。共 p−1 步，每卡收发各 (p−1)S/p，S 是拼齐后的总字节数。\\n\\n若下游能按块独立算，把分片再切成合适的块，通信流与计算流通过事件对齐。接收完成才能读，异步发送和本地消费者都结束才能覆盖缓冲。块太小时启动与同步开销上升，块太大又难以重叠。"
    },
    {
      "question": "PCIe、NVLink 和 RDMA 在多卡通信中各处于哪条路径？",
      "answer": "机内 GPU 可通过 NVLink/NVSwitch 或 PCIe 做对等传输，实际取决于拓扑与 P2P 能力。跨机由网卡和交换网络承载。GPUDirect RDMA 在支持的路径上允许网卡访问 GPU 内存，减少主机中转。\\n\\n先查 GPU 到 GPU、GPU 到 NIC 的拓扑与 NUMA，再对照单链路带宽、并发流量和 collective 的实际消息大小。多卡同时抢同一 NIC 或跨较慢 PCIe 路径时，单链路峰值不能直接相加。"
    },
    {
      "question": "PyTorch Tensor 的 storage、stride、offset 和 contiguous 有什么关系？",
      "answer": "storage 是底层存储，shape 描述逻辑维度，stride 表示各维走一步跨过多少元素。下标 i 的元素偏移为 storage_offset+Σ iⱼ×strideⱼ。转置可以只交换元数据并共享原存储。\\n\\n例如连续 [2,3] 的 stride 是 [3,1]，转置为 [3,2] 后是 [1,3]。contiguous() 在已经满足目标内存格式时可直接返回，否则会分配并拷贝。view 要求布局兼容，reshape 必要时可复制。"
    },
    {
      "question": "FSDP 一轮前反向怎样流转？重计算和预取各有什么代价？",
      "answer": "参数组平时按 rank 分片，前向前 All-Gather 成完整参数。若配置前向后重新切分，反向计算前还要再收集。反向得到梯度后做 Reduce-Scatter，各 rank 用各自梯度分片更新参数。\\n\\n预取下一组参数可以覆盖延迟，同时会增大峰值显存。激活重计算只保存部分边界值，反向时重新执行前向片段，节省激活显存并增加计算。是否多一次参数收集取决于分片边界和参数驻留时机。"
    },
    {
      "question": "MoE 的 FC 和 EP 数据流怎么走？DeepEP 在哪里发挥作用？",
      "answer": "Router 选出每个 token 的专家和权重，dispatch 把输入送到持有专家的 rank，再按专家打包。本地用 Grouped GEMM 处理不同 M 的 FC1，做门控与激活后执行 FC2。combine 把结果送回并按原路由权重合并。\\n\\nDeepEP 提供专家并行的分发与回收通信能力。把可独立执行的共享专家、其他 micro-batch 或符合依赖条件的计算放到通信窗口里。分析时分清专家间负载偏斜、卡内小 GEMM 效率和跨机流量。"
    },
    {
      "question": "显存溢出和集合通信超时同时出现，如何找出第一处异常？",
      "answer": "对齐所有 rank 的 step、micro-batch、最后一次成功的 collective 序号与分配日志。某张卡预取参数或接收大量专家 token 时 OOM，其他卡可能在下一次集合通信上超时。\\n\\n按时间先后查首个退出或未提交的进程，再查各 rank 的 count、dtype、进程组和操作顺序。若所有进程都进入相同操作，再定位网卡、P2P、链路和硬件错误。"
    },
    {
      "question": "手撕连续子数组和，题意没有给全时如何选算法？",
      "answer": "先确认要最大和、等于目标的区间个数，还是只判断是否存在，并询问负数与空区间。原帖没有给出完整约束。\\n\\n若求非空连续子数组最大和，维护 end=max(x,end+x) 并更新全局最大值，初值用首元素。若求和恰为 k 的区间个数，令前缀频次表初始为 {0:1}，对每个新前缀 s 先累加 freq[s−k]，再增加 freq[s]。后者允许负数，期望时间 O(n)，空间 O(n)。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-nv-ai-1",
  "author": "陪小周在coding",
  "company": "NVIDIA（英伟达）",
  "role": "AI Infra",
  "series": "zhou-nv-ai",
  "order": 1,
  "title": "一面",
  "keywords": [
    "性能分析",
    "GPU 架构"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合记",
      "url": "https://www.xiaohongshu.com/explore/6b237602000000000c00ff1a"
    },
    {
      "label": "Nsight Systems 时间线分析",
      "url": "https://docs.nvidia.com/nsight-systems/AnalysisGuide/"
    },
    {
      "label": "Nsight Compute 性能分析",
      "url": "https://docs.nvidia.com/nsight-compute/ProfilingGuide/index.html"
    },
    {
      "label": "CUDA 访存与性能实践",
      "url": "https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    }
  ],
  "questions": [
    {
      "question": "一个 GPU 工作负载卡住或提速不明显，从哪里开始？",
      "answer": "先定义要改善的指标，固定输入、精度、硬件和并发，预热后复现。把端到端时间拆成 CPU 准备、排队、拷贝、计算、通信和同步，找关键路径上最长的可改部分。对可疑环节做一次可验证的替换或消融，再用原始 workload 回测。"
    },
    {
      "question": "PyTorch Profiler、Nsight Systems 和 Nsight Compute 分别回答什么问题？",
      "answer": "PyTorch Profiler 适合把框架算子和调用栈对应起来。Nsight Systems 展示主机提交、CUDA stream、kernel、拷贝和通信之间的依赖。Nsight Compute 查看具体 kernel 的算术强度、内存事务、执行管线和 Warp 等待。详细采样会改变时间，最终收益另用低干扰基准复测。"
    },
    {
      "question": "GPU 时间线有大片空闲，怎样区分供给不足、同步和通信等待？",
      "answer": "先看 CPU 是否及时提交，输入数据和 batch 是否已备好。若 GPU 队列里有任务却未启动，检查 stream 的 event 依赖和跨卡同步。若多个 rank 都卡在同一 collective，找最晚到达的 rank，再反查它前一段计算、数据量和主机调度。"
    },
    {
      "question": "从 GPU 架构看，为什么有大量线程仍可能跑不满？",
      "answer": "线程组成 Warp，SM 在就绪 Warp 之间发射指令。寄存器和共享内存限制驻留量，访存等待、分支分歧或长依赖链会让驻留 Warp 缺少就绪指令。把有效带宽和算力分别与对应上限比较，再决定优化数据复用、并行度还是指令依赖。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-nv-ai-2",
  "author": "陪小周在coding",
  "company": "NVIDIA（英伟达）",
  "role": "AI Infra",
  "series": "zhou-nv-ai",
  "order": 2,
  "title": "二面 · 五轮车轮面",
  "keywords": [
    "ZeRO-3",
    "GPU 架构",
    "FlashAttention",
    "GEMM"
  ],
  "sources": [
    {
      "label": "原帖 · 车轮面合记",
      "url": "https://www.xiaohongshu.com/explore/6b237602000000000c00ff1a"
    },
    {
      "label": "DeepSpeed ZeRO 论文",
      "url": "https://arxiv.org/abs/1910.02054"
    },
    {
      "label": "DeepSpeed ZeRO 分片策略",
      "url": "https://www.deepspeed.ai/tutorials/zero/"
    },
    {
      "label": "CUDA 编程指南",
      "url": "https://docs.nvidia.com/cuda/cuda-programming-guide/index.html"
    },
    {
      "label": "NVIDIA PTX ISA",
      "url": "https://docs.nvidia.com/cuda/parallel-thread-execution/"
    },
    {
      "label": "Hopper 架构指南",
      "url": "https://docs.nvidia.com/cuda/hopper-tuning-guide/index.html"
    },
    {
      "label": "CUTLASS tcgen05 与 TMEM",
      "url": "https://docs.nvidia.com/cutlass/4.5.2/media/docs/pythonDSL/mma_docs/tcgen05_programming.html"
    },
    {
      "label": "FlashAttention",
      "url": "https://arxiv.org/abs/2205.14135"
    },
    {
      "label": "FlashAttention-2 论文",
      "url": "https://arxiv.org/abs/2307.08691"
    },
    {
      "label": "FlashAttention-3",
      "url": "https://arxiv.org/abs/2407.08608"
    },
    {
      "label": "FlashAttention-4",
      "url": "https://arxiv.org/abs/2603.05451"
    },
    {
      "label": "FP8 数值格式",
      "url": "https://arxiv.org/abs/2209.05433"
    },
    {
      "label": "KIVI 论文",
      "url": "https://arxiv.org/abs/2402.02750"
    },
    {
      "label": "RMSNorm 论文",
      "url": "https://arxiv.org/abs/1910.07467"
    },
    {
      "label": "NCCL 算法与协议配置",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/env.html"
    },
    {
      "label": "NVIDIA RDMA 编程手册",
      "url": "https://docs.nvidia.com/rdma-aware-networks-programming-user-manual-1-7.pdf"
    }
  ],
  "questions": [
    {
      "question": "第 1、3、5 轮合记中的线性层，Y=WX 的反向如何推导？",
      "answer": "设 W 为 [M,K]，X 为 [K,N]，上游梯度 G 为 [M,N]。由 dY=dW·X+W·dX 得到 ∂L/∂W=GXᵀ，∂L/∂X=WᵀG。前向约 2MKN 次浮点运算，若两个梯度都需要，反向两次 GEMM 约 4MKN。实际耗时仍受矩阵形状、算子融合、重计算和通信重叠影响。"
    },
    {
      "question": "ZeRO-3 的前向、反向通信量相同吗？",
      "answer": "假设每步一次前反向，前向后重新分片，参数和梯度通信都用同一位宽。完整参数为 S 字节，数据并行度 p，按 Ring 每卡单向发送计。前向参数 All-Gather 约为 (p−1)S/p。反向重取参数再 Reduce-Scatter 梯度，约为 2(p−1)S/p。保留完整参数到反向、不同梯度精度或累积策略都会改变这个比例。"
    },
    {
      "question": "Grid、Block、Warp、线程和 SM 的映射是什么？",
      "answer": "一次 kernel 启动形成 Grid。Grid 划分成 Block，Block 内每 32 个连续线程组成一个 Warp。同一 Block 的线程驻留在同一个 SM 上，SM 可以同时容纳多个 Block。线程有自己的寄存器状态，块内线程可通过共享内存和块级同步协作。"
    },
    {
      "question": "SM 利用率、Occupancy 和算力利用率为什么会给出不同结论？",
      "answer": "Occupancy 衡量驻留 Warp 相对硬件上限的比例。SM 活跃度反映采样或周期内是否存在活跃工作，算力利用率则看具体执行管线或有效 FLOPs 达到的比例。即使大量 Warp 已驻留，同时等待同一类内存请求时，矩阵管线仍可能空闲。"
    },
    {
      "question": "SIMT 和 SIMD 的编程语义有什么区别？",
      "answer": "SIMD 由一条向量指令对多个数据通道执行同一操作。SIMT 让程序员写单线程逻辑，硬件把多个线程组成 Warp 协同发射。各线程有独立的寄存器、地址和分支条件，分歧时可能要分批执行有效 lane。需要交换数据时要遵守参与线程和同步约束。"
    },
    {
      "question": "FlashAttention-1 到 4 各解决什么瓶颈？",
      "answer": "FA1 用分块和在线 Softmax 避免把完整分数矩阵写入 HBM。FA2 增加 Q 块并行度，减少 Warp 间部分结果交换和非矩阵运算。FA3 在 Hopper 上重叠 TMA、异步矩阵乘与 Softmax，加入低精度路径。FA4 面向 Blackwell，重排流水线、降低指数与重缩放开销，并利用 TMEM 与双 CTA 矩阵乘。"
    },
    {
      "question": "Ampere、Hopper、Blackwell 上，TMA 和 TMEM 的角色怎样区分？",
      "answer": "Ampere 用 cp.async 重叠全局到共享内存的拷贝与计算。Hopper 用 TMA 批量搬运多维张量，再由 4 个 Warp 协作发射 WGMMA。Blackwell 的 SM100 用 tcgen05.mma，单线程可触发矩阵运算，累加器能放进专用 TMEM。TMA 负责搬数据，TMEM 是 Tensor Core 路径可使用的片上存储。"
    },
    {
      "question": "Tensor Core 变快后，Softmax 为什么会成为瓶颈？",
      "answer": "QKᵀ 和 PV 主要跑矩阵管线，行最大值、指数、求和及旧结果重缩放依赖其他执行资源。矩阵吞吐增长更快时，指数指令或共享内存的时间占比上升。可让下一块矩阵乘和当前 Softmax 交叠，或像 FA4 那样让部分指数由软件近似完成，并减少不必要的重缩放。"
    },
    {
      "question": "FP8 和 INT8 同为 8 位，权重、激活与 KV 的选型有何不同？",
      "answer": "INT8 通常在 scale 下使用均匀格点，FP8 有指数与尾数，能以变化的间距覆盖不同量级。权重固定，方便离线按通道或组定标。激活随输入变化，可比较静态校准和动态按 token 缩放。KV 长期保存且反复读取，需单独衡量 K 对注意力分数、V 对加权结果的误差和读时解量化开销。"
    },
    {
      "question": "KIVI 为什么对 K 和 V 采用不同的量化粒度？",
      "answer": "K 的离群值常集中在固定通道，把同一通道跨 token 分组量化，能隔离这些异常通道。V 按 token 量化，更能控制高权重位置对输出误差的影响。KIVI 将历史分组压到低比特，并保留最近一段高精度缓存，凑够组后再处理。还要把 scale、零点和残留缓存算入占用。"
    },
    {
      "question": "固定芯片面积下，CPU 应该多做核心、缓存还是执行单元？",
      "answer": "先按目标负载测 IPC、分支失败、缓存未命中、内存带宽和可并行比例。串行关键路径受前端和分支影响时，增加核心收益有限。大量独立任务且带宽充足时，多核更有价值。工作集略大于缓存且复用高时，可先评估扩容。最终用同面积、功耗和工艺约束下的时延或吞吐选择。"
    },
    {
      "question": "RMSNorm 能像 FlashAttention 那样分块归约吗？",
      "answer": "能。各块分别保存平方和与有效元素个数，合并后得到全行的倒均方根。与 Attention 可直接在线累加最终加权向量不同，RMSNorm 每个位置还要乘全行统一的因子，输出前需要保留原输入或再读一次。超长行可跨多个线程块先算部分和，再用后续阶段归一化。"
    },
    {
      "question": "NCCL 协议与 RDMA 各位于哪一层？",
      "answer": "All-Reduce 是通信语义，Ring 或 Tree 决定传输拓扑与顺序，Simple、LL、LL128 决定分块和同步方式。跨机可使用 RDMA 作为数据通道，让网卡按已注册缓冲区和队列请求搬运数据。小消息重点测固定时延，大消息看带宽和与计算的有效重叠。"
    },
    {
      "question": "第 2 轮手撕 GEMM，怎样从矩阵形状推导 Tile、计算量与读写量？",
      "answer": "令 A 为 [M,K]、B 为 [K,N]。一个 Block 负责 BM×BN 个输出，沿 K 每次加载 BM×BK 和 BK×BN 两块到共享内存，所有线程复用它们并在寄存器里累加。整个 GEMM 的算术量约为 2MNK FLOPs。一个 K 步做 2BM·BN·BK 次运算，输入读量为 BK(BM+BN) 个元素。",
      "example": {
        "text": "若各维整除，忽略跨块缓存命中和初始 C 的读取，所有 Block 合计从全局内存读约 MNK(1/BN+1/BM) 个输入元素，再写 MN 个结果。Tile 放大能提高复用，也会增加寄存器和共享内存压力。",
        "code": {
          "caption": "CUDA 风格伪代码，每线程计算一个输出",
          "text": "row = blockIdx.y * BM + threadIdx.y\ncol = blockIdx.x * BN + threadIdx.x\nacc = 0\nfor base in range(0, K, BK):\n    load_A_tile_with_zero_padding(A, As, base)\n    load_B_tile_with_zero_padding(B, Bs, base)\n    block_sync()\n    for k in range(BK):\n        acc += As[threadIdx.y,k] * Bs[k,threadIdx.x]\n    block_sync()\nif row < M and col < N:\n    C[row,col] = acc"
        }
      }
    },
    {
      "question": "第 4 轮架构设计，怎样把数据流和控制面讲清楚？",
      "answer": "先画一次请求从入口到结果返回的完整路径，标明每步的数据大小、位置、依赖及谁持有缓冲区。控制面管理配置、资源分配、拓扑、健康状态和重试策略，数据面执行传输、计算和结果回传。用请求 ID 和版本关联两边，补上队列满、取消、超时或节点故障时的处理。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-nv-devtools-1",
  "author": "陪小周在coding",
  "company": "NVIDIA（英伟达）",
  "role": "GPU Dev Tools",
  "series": "zhou-nv-devtools",
  "order": 1,
  "title": "一面",
  "keywords": [
    "DAG",
    "事件模拟",
    "知识库"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合记",
      "url": "https://www.xiaohongshu.com/explore/6b21ecb1000000002903c5d8"
    },
    {
      "label": "Python TopologicalSorter",
      "url": "https://docs.python.org/3/library/graphlib.html"
    },
    {
      "label": "RAG 原论文",
      "url": "https://arxiv.org/abs/2005.11401"
    }
  ],
  "questions": [
    {
      "question": "给一组带依赖和耗时的任务，怎样模拟调度顺序与完成时间？",
      "answer": "用有向边 u→v 表示 v 等待 u 完成。先建入度和后继表，将入度为零的任务放入就绪队列，运行中的任务按结束时间维护最小堆。只要有空闲执行单元就发任务，否则把时钟跳到下一次完成事件。先处理该时刻所有完成项，再挑下一轮任务。"
    },
    {
      "question": "任务有环、资源数有限或多个任务同时就绪时怎么处理？",
      "answer": "就绪和运行队列都空了但仍有未完成任务，说明存在环或缺失依赖。资源有限时按给定优先级、任务 ID 等稳定规则派发。无限资源时关键路径长度决定最短工期，有限资源下它只是下界，任意就绪优先策略未必最优。",
      "example": {
        "text": "下例假设任务编号为 0 到 n−1，时长非负，所有任务使用同一种执行资源。派发时优先选择较小的任务编号。",
        "code": {
          "caption": "Python · 有限资源 DAG 事件模拟",
          "text": "from heapq import heapify, heappush, heappop\n\ndef simulate(cost, edges, workers):\n    if workers < 1:\n        raise ValueError(\"workers\")\n    n = len(cost)\n    adj, deg = [[] for _ in cost], [0] * n\n    for u, v in edges:\n        adj[u].append(v)\n        deg[v] += 1\n    ready = [i for i in range(n) if deg[i] == 0]\n    heapify(ready)\n    running, timeline, now = [], [], 0\n    while ready or running:\n        while ready and len(running) < workers:\n            u = heappop(ready)\n            end = now + cost[u]\n            heappush(running, (end, u))\n            timeline.append((u, now, end))\n        now = running[0][0]\n        while running and running[0][0] == now:\n            _, u = heappop(running)\n            for v in adj[u]:\n                deg[v] -= 1\n                if deg[v] == 0:\n                    heappush(ready, v)\n    if len(timeline) != n:\n        raise ValueError(\"cycle\")\n    return now, timeline"
        }
      }
    },
    {
      "question": "用一个小例子说明，依赖什么时候才算解除？",
      "answer": "两个执行单元同时运行 A、B，耗时分别为 2 和 5。C 耗时 3，依赖 A 和 B。A 在时刻 2 完成后，C 的入度仍为 1，必须等 B 在时刻 5 完成，C 才能从 5 跑到 8。若在派发时就减少后继入度，会错误地让 C 与 B 重叠。"
    },
    {
      "question": "做技术知识库时，文档怎样入库，怎样判断回答可靠？",
      "answer": "按标题、代码段和版本切分文档，保留来源、设备与软件版本。查询时可结合关键词和向量检索，再重排相关段落，并要求回答给出处。离线分别测检索是否找到正确段落、最终答案与证据是否一致，以及找不到证据时能否说明缺失。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-nv-devtools-2",
  "author": "陪小周在coding",
  "company": "NVIDIA（英伟达）",
  "role": "GPU Dev Tools",
  "series": "zhou-nv-devtools",
  "order": 2,
  "title": "二面",
  "keywords": [
    "DMA",
    "虚拟内存",
    "页表",
    "内存分配"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合记",
      "url": "https://www.xiaohongshu.com/explore/6b21ecb1000000002903c5d8"
    },
    {
      "label": "Linux 页表",
      "url": "https://docs.kernel.org/mm/page_tables.html"
    },
    {
      "label": "Linux DMA 映射",
      "url": "https://docs.kernel.org/core-api/dma-api-howto.html"
    },
    {
      "label": "Linux 内存管理",
      "url": "https://docs.kernel.org/admin-guide/mm/concepts.html"
    },
    {
      "label": "Linux 内存分配 API",
      "url": "https://docs.kernel.org/core-api/mm-api.html"
    },
    {
      "label": "Linux x86 TLB",
      "url": "https://docs.kernel.org/arch/x86/tlb.html"
    }
  ],
  "questions": [
    {
      "question": "DMA 如何搬数据？CPU、设备和 IOMMU 各负责什么？",
      "answer": "驱动准备缓冲区，调用 DMA 映射接口拿到设备可用的地址，并把地址、方向和长度写入描述符。设备的 DMA 引擎按描述符搬运数据，再通过完成事件或中断通知软件。IOMMU 可将设备看到的 I/O 虚拟地址映射到物理页。驱动还要按平台的一致性规则同步并在完成后解除映射。"
    },
    {
      "question": "CPU 访问虚拟地址时，如何找到物理地址？",
      "answer": "虚拟地址分为虚拟页号和页内偏移。MMU 先查 TLB，命中且权限允许时用物理页框号拼上原偏移。未命中时通过多级页表定位映射，映射有效就填入 TLB。页不存在或权限不满足时触发页故障，由操作系统判断是否分配、换入或报告错误。"
    },
    {
      "question": "4 KiB 页、每项 8 字节，为什么一级页表索引占 9 位？",
      "answer": "一张 4 KiB 的页表页能装 4096/8=512 项，所以每级需要 9 位索引。以 48 位虚拟地址、四级页表和普通页为例，拆成 9+9+9+9+12 位。低 12 位表示页内偏移，每层只在需要的区域分配下级表，稀疏地址空间可以少占不少内存。"
    },
    {
      "question": "虚拟地址 0x401234 怎么按四级页表拆？",
      "answer": "从高到低，四级索引分别为 0、0、2、1，页内偏移为 0x234。每次从某张表的基址加索引乘以 8 找到表项，取下一张表或页框的基址。假设最终页框基址为 0xABC000，则对应物理地址是 0xABC234。该算例采用 4 KiB 普通页。"
    },
    {
      "question": "进程切换后，同一个虚拟地址为什么能指向不同物理页？",
      "answer": "不同进程通常拥有各自的地址空间和页表根，系统切换时装入对应上下文。TLB 可借助 ASID 或 PCID 区分地址空间，也可以在必要时使旧条目失效。共享地址空间的线程切换通常无需更换页表根。共享内存则可以让不同进程的映射指向相同物理页。"
    },
    {
      "question": "Buddy 伙伴系统怎样找到连续页？Slab 又解决什么问题？",
      "answer": "Buddy 按 2 的幂次管理连续物理页块。需要 3 页时可申请 4 页，缺少合适块就拆更大块，释放时与同阶且空闲的伙伴递归合并。Slab 类分配器在页上切出许多同类小对象，复用对象槽，避免每个小对象都单独申请整页。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-cambricon-infra-1",
  "author": "陪小周在coding",
  "company": "寒武纪",
  "role": "AI Infra",
  "series": "zhou-cambricon-infra",
  "order": 1,
  "title": "一面",
  "keywords": [
    "集合通信",
    "Ring / Tree",
    "EP",
    "Ulysses"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合记",
      "url": "https://www.xiaohongshu.com/explore/6b28be40000000002a005cd0"
    },
    {
      "label": "NCCL 集合通信定义",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/usage/collectives.html"
    },
    {
      "label": "NCCL 逻辑通信量",
      "url": "https://github.com/NVIDIA/nccl-tests/blob/master/doc/PERFORMANCE.md"
    },
    {
      "label": "NCCL 双二叉树",
      "url": "https://developer.nvidia.com/blog/massively-scale-deep-learning-training-nccl-2-4/"
    },
    {
      "label": "DeepSpeed Ulysses",
      "url": "https://github.com/deepspeedai/DeepSpeed/blob/master/blogs/deepspeed-ulysses/README.md"
    },
    {
      "label": "Megatron-LM 论文",
      "url": "https://arxiv.org/abs/1909.08053"
    },
    {
      "label": "DeepEP 的 dispatch / combine",
      "url": "https://github.com/deepseek-ai/DeepEP"
    }
  ],
  "questions": [
    {
      "question": "All-Gather、Reduce-Scatter、All-Reduce 各自产生什么结果？",
      "answer": "以 4 卡为例。All-Gather 将每卡的一段输入依 rank 顺序拼接，每卡都得到 4 段。Reduce-Scatter 先将各卡同一位置的值归约，再按 rank 各分一段。All-Reduce 让每卡都有完整归约结果。对等长分片和相同归约操作，可先 Reduce-Scatter 再 All-Gather 实现 All-Reduce。"
    },
    {
      "question": "给定 Tensor 大小，Ring 三种操作的通信量怎么算？",
      "answer": "以完整逻辑张量 S 字节、p 卡、只算每卡发送为口径。Ring 的 Reduce-Scatter 和 All-Gather 各走 p−1 步，每一步发 S/p，All-Reduce 是两者之和。4 卡上完整 8 MiB 张量分别为 6、6、12 MiB。若给的是 All-Gather 每卡输入 8 MiB，完整结果是 32 MiB，每卡要发 24 MiB。"
    },
    {
      "question": "Ring 与 Tree All-Reduce 的优缺点？",
      "answer": "Ring 每卡流量均衡，大消息有利于持续利用链路，启动步数随卡数线性增加。树形归约向上汇总、向下广播，平衡树关键路径的层数按对数增长，小消息更容易受益。普通单树内部节点流量较重。NCCL 的互补双树把数据分成两部分，分摊中间节点负载。"
    },
    {
      "question": "MoE 的 EP 为什么用 All-to-All，数据量怎么估？",
      "answer": "Router 将每个 token 送到选中的专家，目标 rank 和实际 token 数各不相同，故需按目的地交换数据。设本卡 T 个 token、每个选 k 个专家、隐藏维 h、每元素 b 字节。朴素逐专家复制的 dispatch 载荷约 Tkhb×远端比例，再加元数据。combine 把专家输出传回，若可在同一目的 rank 合并重复传输，实际字节会变化。"
    },
    {
      "question": "Ulysses 如何把序列分片换成头分片？",
      "answer": "初始每卡拥有部分位置的全部 Q/K/V 头。第一次 All-to-All 按头重排，使每卡获得完整序列的一组头，本地算 Attention。第二次 All-to-All 将输出还原成局部序列、完整头的布局。头数够切时很直接，遇到 GQA 的少量 KV 头，需要考虑复制、重排或与 Ring CP 组合。"
    },
    {
      "question": "TP 如何切 Attention 和 MLP？为什么常用列并行接行并行？",
      "answer": "按 Y=XW 记，列并行沿 W 的输出维切，行并行沿输入维切。QKV 投影按头切输出，算完本地 Attention 后让 O 投影接收本地输入分片，末尾归约。MLP 的 gate/up 在对应中间通道上切分，本地完成激活与相乘，down 投影再归约，省去中间一次全量拼接。"
    },
    {
      "question": "TP、EP 和序列并行可以一起用吗？",
      "answer": "可以，但要逐层写出 rank 组和张量布局。先看 Attention 的头和序列怎么分，进入 MoE 前 token 是否已在 TP 组复制，再决定如何去重或分片后 dispatch，最后恢复残差分支要求的布局。TP 和 EP 可以复用一部分设备组，卡数不能一概把所有并行度机械相乘。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-cambricon-infra-2",
  "author": "陪小周在coding",
  "company": "寒武纪",
  "role": "AI Infra",
  "series": "zhou-cambricon-infra",
  "order": 2,
  "title": "二面",
  "keywords": [
    "训练流水线",
    "1F1B",
    "交错调度",
    "激活显存"
  ],
  "sources": [
    {
      "label": "原帖 · 一、二面合记",
      "url": "https://www.xiaohongshu.com/explore/6b28be40000000002a005cd0"
    },
    {
      "label": "Megatron 交错流水线",
      "url": "https://arxiv.org/abs/2104.04473"
    },
    {
      "label": "PyTorch 流水线调度",
      "url": "https://docs.pytorch.org/docs/main/distributed/pipelining.html"
    },
    {
      "label": "Megatron 并行策略",
      "url": "https://docs.nvidia.com/nemo/megatron-bridge/latest/parallelisms.html"
    }
  ],
  "questions": [
    {
      "question": "1F1B 怎么排？首尾阶段为什么仍然有气泡？",
      "answer": "先做若干次前向暖机，等下游的梯度回来，稳态交替执行一次前向和一次反向。最后停止注入新微批，排空剩余反向。暖机时下游没有激活，排空时部分上游等待梯度。等时、无额外通信开销的经典同步流水线，p 段、m 微批时，空闲时间占总时间约为 (p−1)/(m+p−1)。"
    },
    {
      "question": "从 GPipe 切到 1F1B，激活显存怎样变化？",
      "answer": "GPipe 先做完整批次的 m 次前向，反向开始前可能保留 m 份微批激活。经典 1F1B 让已完成反向的微批尽早释放。若 stage 编号 i 从 0 开始，标准非交错调度下，在途微批峰值通常约为 min(m,p−i)。例如 p=4、m=8，最前段大约保留 4 份，最后一段约 1 份。"
    },
    {
      "question": "交错 1F1B 怎样把虚拟 stage 放到物理卡上？",
      "answer": "每个物理 rank 再持有多个较小模型段。例如 4 卡、每卡 2 段，把 8 个连续层组依次放到 0、1、2、3、0、1、2、3。调度器在本地多个虚拟段之间选择已就绪的前向或反向，从而把原来一个大阶段的等待拆成更小的时间槽。"
    },
    {
      "question": "交错后 bubble 与激活显存会一起按比例下降吗？",
      "answer": "理想等时时，每卡持有 v 个虚拟段，气泡时长可缩到普通流水的约 1/v，但跨段收发次数增加。激活峰值取决于同一卡上所有虚拟段在同一时刻保留了多少微批，以及每段保存的激活大小。单段变小、同时在途的微批却可能更多，峰值要按具体调度求和或测量。"
    },
    {
      "question": "怎样推导单卡激活峰值，并继续压显存？",
      "answer": "画出每个微批每段的前向完成到反向释放的存活区间，按时刻累计这些区间内的真实字节数并取最大值。再加上通信缓冲与算子临时空间。可以缩小微批、按层重计算或切分序列，但要同时核对重算时间、更多通信以及小矩阵效率。"
    }
  ]
});

interviewRounds.push({
  "id": "zhou-cambricon-comm-1",
  "author": "陪小周在coding",
  "company": "寒武纪",
  "role": "通信库",
  "series": "zhou-cambricon-comm",
  "order": 1,
  "title": "换组加面",
  "keywords": [
    "NCCL 协议",
    "RDMA",
    "QP / CQ"
  ],
  "sources": [
    {
      "label": "原帖 · 换组加面",
      "url": "https://www.xiaohongshu.com/explore/6b28be40000000002a005cd0"
    },
    {
      "label": "NCCL 算法与协议配置",
      "url": "https://docs.nvidia.com/deeplearning/nccl/user-guide/docs/env.html"
    },
    {
      "label": "NCCL LL 协议实现",
      "url": "https://github.com/NVIDIA/nccl/blob/master/src/device/prims_ll.h"
    },
    {
      "label": "NCCL LL128 协议实现",
      "url": "https://github.com/NVIDIA/nccl/blob/master/src/device/prims_ll128.h"
    },
    {
      "label": "NVIDIA RDMA 编程手册",
      "url": "https://docs.nvidia.com/rdma-aware-networks-programming-user-manual-1-7.pdf"
    },
    {
      "label": "RDMA 发送请求",
      "url": "https://man7.org/linux/man-pages/man3/ibv_post_send.3.html"
    },
    {
      "label": "RDMA 完成队列",
      "url": "https://man7.org/linux/man-pages/man3/ibv_poll_cq.3.html"
    }
  ],
  "questions": [
    {
      "question": "集合通信语义、通信算法、传输协议和物理链路怎样区分？",
      "answer": "All-Reduce 规定各卡最终获得归约结果。Ring、Tree 决定先和谁交换、分几步完成。NCCL 的 Simple、LL 和 LL128 决定数据如何切片和表示就绪状态。实际链路可以是本机 GPU 互联或跨机网络。设计通信库时应分别考虑这几层。"
    },
    {
      "question": "Simple、LL、LL128 如何在时延和有效载荷间取舍？",
      "answer": "Simple 通常以较大连续块搬运，并用进度信息协调生产和消费。经典 LL 将数据与标记紧密交错，16 字节中约 8 字节是有效数据，适合较小时延敏感的消息。LL128 在 128 字节中用 8 字节做标记，有效载荷约 120 字节。实际协议取决于平台支持、消息大小与拓扑，需按真实分布测量。"
    },
    {
      "question": "RDMA 中 QP、SQ、RQ 和 CQ 分别做什么？",
      "answer": "一个队列对 QP 包含发送队列 SQ 和接收队列 RQ，也可以按配置共享接收队列。应用提交工作请求，网卡按描述符执行。完成队列 CQ 存放完成项，轮询方通过工作请求 ID、状态和完成类型匹配原来的操作。多个 QP 可关联同一个 CQ。"
    },
    {
      "question": "Send/Recv 和 RDMA Read/Write 对接收队列的要求相同吗？",
      "answer": "常规 Send 需要对端预先投递可用的接收缓冲，完成后对端得到接收完成项。普通单边 Read/Write 使用授权的远端内存区域，通常不消耗远端 RQ 条目。Write with Immediate 还带对端通知，需要对端有可用的接收请求。"
    },
    {
      "question": "本端看到发送完成后，缓冲区就能复用吗？对端业务处理完了吗？",
      "answer": "普通非 inline 发送通常要等成功的本地完成信号，或按顺序和批量通知规则确认之前的操作已完成，再复用本地源缓冲区。对端应用是否已经消费数据由上层协议决定。若要安全地复用远端槽位，还需要完成通知、确认或信用机制。"
    }
  ]
});
